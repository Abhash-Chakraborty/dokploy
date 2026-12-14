import {
	CLEANUP_ORDER,
	type CleanupCategory,
	cacheEvictionOrder,
	ciContainersScript,
	type DiskReading,
	imagesScript,
	orphanLogFiles,
	orphanVolumes,
	PRESSURE_COOLDOWN_MS,
	PRESSURE_STUCK_COOLDOWN_MS,
	parseCacheInventory,
	parseDiskReading,
	parseVolumes,
	pressureDue,
	removeVolumeScript,
	resolvePressurePolicy,
	runCleanupSteps,
} from "@dokploy/server/services/abhash/cleanup/pressure";
import { describe, expect, it } from "vitest";

const GB = 1024 ** 3;
const disk = (percent: number): DiskReading => ({
	usedBytes: percent * GB,
	totalBytes: 100 * GB,
	percent,
});

/** A fake server whose disk drops by the given points after each step. */
const fakeServer = (
	start: number,
	drops: Partial<Record<CleanupCategory, number>>,
) => {
	let percent = start;
	const ran: CleanupCategory[] = [];
	return {
		ran,
		measure: async () => disk(percent),
		exec: async (category: CleanupCategory) => {
			ran.push(category);
			percent -= drops[category] ?? 0;
		},
	};
};

describe("pressure policy", () => {
	it("is on by default for build servers and off elsewhere", () => {
		expect(resolvePressurePolicy("build").enabled).toBe(true);
		expect(resolvePressurePolicy("both").enabled).toBe(true);
		expect(resolvePressurePolicy("deploy").enabled).toBe(false);
		expect(resolvePressurePolicy("host").enabled).toBe(false);
		expect(resolvePressurePolicy("deploy").threshold).toBe(85);
	});

	it("lets the switch and threshold be overridden per server", () => {
		const policy = resolvePressurePolicy("build", {
			enabled: false,
			threshold: 90,
		});
		expect(policy).toEqual({ enabled: false, threshold: 90, defaulted: false });
		expect(resolvePressurePolicy("deploy", { enabled: true }).enabled).toBe(
			true,
		);
	});

	it("keeps the threshold in a sane range", () => {
		expect(resolvePressurePolicy("build", { threshold: 10 }).threshold).toBe(
			50,
		);
		expect(resolvePressurePolicy("build", { threshold: 100 }).threshold).toBe(
			98,
		);
	});
});

describe("pressureDue", () => {
	const now = Date.parse("2026-12-12T12:00:00Z");
	const ago = (ms: number) => new Date(now - ms);

	it("only fires above the threshold", () => {
		expect(
			pressureDue({ percent: 84, threshold: 85, lastRun: null, now }),
		).toBe(false);
		expect(
			pressureDue({ percent: 85, threshold: 85, lastRun: null, now }),
		).toBe(true);
		expect(
			pressureDue({ percent: undefined, threshold: 85, lastRun: null, now }),
		).toBe(false);
	});

	it("waits out the cooldown after a run", () => {
		const lastRun = {
			createdAt: ago(PRESSURE_COOLDOWN_MS - 1000),
			diskAfter: 60,
			threshold: 85,
		};
		expect(pressureDue({ percent: 90, threshold: 85, lastRun, now })).toBe(
			false,
		);
		expect(
			pressureDue({
				percent: 90,
				threshold: 85,
				lastRun: { ...lastRun, createdAt: ago(PRESSURE_COOLDOWN_MS + 1000) },
				now,
			}),
		).toBe(true);
	});

	it("waits longer after a run that could not get under the line", () => {
		const stuck = {
			createdAt: ago(2 * 60 * 60_000),
			diskAfter: 92,
			threshold: 85,
		};
		expect(
			pressureDue({ percent: 92, threshold: 85, lastRun: stuck, now }),
		).toBe(false);
		expect(
			pressureDue({
				percent: 92,
				threshold: 85,
				lastRun: {
					...stuck,
					createdAt: ago(PRESSURE_STUCK_COOLDOWN_MS + 1000),
				},
				now,
			}),
		).toBe(true);
	});
});

describe("runCleanupSteps", () => {
	it("runs build cache, containers, images, CI, logs, tidy, then volumes", () => {
		expect(CLEANUP_ORDER).toEqual([
			"buildCache",
			"containers",
			"images",
			"platformImages",
			"ciContainers",
			"ciCaches",
			"logs",
			"containerLogs",
			"journal",
			"packages",
			"volumes",
		]);
	});

	it("leaves out the steps a server turned off, and says why", async () => {
		const server = fakeServer(90, { buildCache: 3, containers: 1, images: 4 });
		const skipped: string[] = [];
		await runCleanupSteps({
			trigger: "manual",
			threshold: 85,
			...server,
			order: ["buildCache", "containers", "images", "volumes"],
			skip: (category) =>
				category === "containers" || category === "volumes"
					? "Off on this server"
					: undefined,
			onEvent: (event) => {
				if (event.type === "skipped")
					skipped.push(`${event.category}: ${event.reason}`);
			},
		});
		expect(server.ran).toEqual(["buildCache", "images"]);
		expect(skipped).toEqual([
			"containers: Off on this server",
			"volumes: Off on this server",
		]);
	});

	it("stops a pressure run as soon as the disk is under the threshold", async () => {
		const server = fakeServer(90, { buildCache: 3, images: 4 });
		const outcome = await runCleanupSteps({
			trigger: "pressure",
			threshold: 85,
			...server,
		});
		// Without a skip rule every step is eligible; the server's steps decide in runCleanup.
		expect(server.ran).toEqual(["buildCache", "containers", "images"]);
		expect(outcome.before.percent).toBe(90);
		expect(outcome.after.percent).toBe(83);
		expect(outcome.freed).toEqual({
			buildCache: 3 * GB,
			containers: 0,
			images: 4 * GB,
		});
	});

	it("only removes CI caches while the disk is over the threshold", async () => {
		const server = fakeServer(60, { buildCache: 5 });
		await runCleanupSteps({ trigger: "manual", threshold: 85, ...server });
		expect(server.ran).toEqual([
			"buildCache",
			"containers",
			"images",
			"platformImages",
			"ciContainers",
			"logs",
			"containerLogs",
			"journal",
			"packages",
			"volumes",
		]);

		const full = fakeServer(95, { buildCache: 1, images: 1, ciContainers: 1 });
		await runCleanupSteps({ trigger: "pressure", threshold: 85, ...full });
		expect(full.ran).toEqual([
			"buildCache",
			"containers",
			"images",
			"platformImages",
			"ciContainers",
			"ciCaches",
			"logs",
			"containerLogs",
			"journal",
			"packages",
			"volumes",
		]);
	});

	it("keeps going when a step fails and reports it", async () => {
		const server = fakeServer(90, { images: 10 });
		const outcome = await runCleanupSteps({
			trigger: "pressure",
			threshold: 85,
			measure: server.measure,
			exec: async (category) => {
				if (category === "buildCache") throw new Error("daemon busy");
				await server.exec(category);
			},
		});
		expect(outcome.errors).toEqual(["buildCache: daemon busy"]);
		expect(outcome.after.percent).toBe(80);
	});

	it("never counts growth as freed space", async () => {
		let percent = 90;
		const outcome = await runCleanupSteps({
			trigger: "manual",
			threshold: 85,
			measure: async () => disk(percent),
			exec: async () => {
				percent += 1;
			},
			order: ["buildCache"],
		});
		expect(outcome.freed.buildCache).toBe(0);
	});
});

describe("never-touch rules", () => {
	it("keeps images of every container, running or stopped, and every service", () => {
		const script = imagesScript({
			imageAgeHours: 72,
			buildCacheGb: 10,
			buildCacheAgeHours: 168,
		});
		expect(script).toContain("docker ps -aq");
		expect(script).toContain("docker service ls -q");
		expect(script).toContain("24 * 3600");
		expect(script).not.toContain("prune --all");
	});

	it("removes only finished CI containers, never running ones, and no volumes", () => {
		const script = ciContainersScript();
		expect(script).toContain("label=com.abhash.ci=1");
		expect(script).toContain("status=exited");
		expect(script).not.toContain("status=running");
		expect(script).not.toMatch(/rm -f|rm -v|-v\b|volume/);
	});

	it("never offers a CI cache a container is using, and evicts the oldest first", () => {
		const caches = parseCacheInventory(
			[
				"dokploy-ci-cache-a 300 1024 0",
				"dokploy-ci-cache-b 100 2048 0",
				"dokploy-ci-cache-c 50 4096 1",
			].join("\n"),
		);
		expect(cacheEvictionOrder(caches).map((cache) => cache.name)).toEqual([
			"dokploy-ci-cache-b",
			"dokploy-ci-cache-a",
		]);
		expect(caches[1]?.sizeBytes).toBe(2048 * 1024);
	});

	it("lists only unused volumes of services that no longer exist", () => {
		const volumes = parseVolumes(
			[
				"postgres-gone-abc123-data\t0\t",
				"postgres-live-def456-data\t0\t",
				"postgres-busy-aaa111-data\t1\t",
				"compose-old-xyz789_db\t0\tcom.docker.compose.project=compose-old-xyz789;",
				"dokploy-postgres-data\t0\t",
				"dokploy-ci-cache-repo-1234abcd\t0\tcom.abhash.ci.cache=1;",
				"my-own-volume\t0\t",
				"app-mounted-qwe123-data\t0\t",
			].join("\n"),
		);
		const orphans = orphanVolumes(
			volumes,
			new Set(["postgres-live-def456"]),
			new Set(["app-mounted-qwe123-data"]),
		);
		expect(orphans).toEqual([
			{ name: "compose-old-xyz789_db", owner: "compose-old-xyz789" },
			{ name: "postgres-gone-abc123-data", owner: "postgres-gone-abc123" },
		]);
	});

	it("re-checks that a volume is unused right before removing it", () => {
		const script = removeVolumeScript("postgres-gone-abc123-data");
		expect(script).toContain("docker ps -aq --filter volume=");
		expect(script).toContain("echo busy");
	});

	it("removes only log files no kept deployment points at", () => {
		const files = [
			{ path: "/etc/dokploy/logs/app-a/app-a-1.log", sizeBytes: 10 },
			{ path: "/etc/dokploy/logs/app-a/app-a-2.log", sizeBytes: 20 },
			{ path: "/etc/other/x.log", sizeBytes: 5 },
		];
		expect(
			orphanLogFiles(
				files,
				new Set(["/etc/dokploy/logs/app-a/app-a-2.log"]),
				"/etc/dokploy/logs",
			),
		).toEqual([{ path: "/etc/dokploy/logs/app-a/app-a-1.log", sizeBytes: 10 }]);
	});
});

describe("parseDiskReading", () => {
	it("reads df -Pk output", () => {
		expect(parseDiskReading("8000000 10000000 80\n")).toEqual({
			usedBytes: 8000000 * 1024,
			totalBytes: 10000000 * 1024,
			percent: 80,
		});
		expect(() => parseDiskReading("")).toThrow();
	});
});
