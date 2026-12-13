import { execFileSync } from "node:child_process";
import {
	acmeCertificates,
	BACKUP_STALE_HOURS,
	backupStale,
	capDaemonLogsScript,
	containerLogInventoryScript,
	containerLogListScript,
	containerLogShrinkScript,
	containerLogTrimPlan,
	containerLogTrimScript,
	DEFAULT_LOG_LIMITS,
	daemonLogScript,
	forecastDisk,
	longStopped,
	mergeDaemonLogConfig,
	oldPlatformImages,
	type PlatformImage,
	parseContainerLogInventory,
	parseContainerLogList,
	parseDaemonCapState,
	parseDockerRoot,
	parseFreed,
	parseMemoryUsage,
	parseServiceInventory,
	percentile,
	rightsize,
	serviceLogDriver,
	serviceOfContainer,
	suggestedMemory,
	topGrowers,
} from "@dokploy/server/services/abhash/upkeep/logic";
import { describe, expect, it } from "vitest";

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const DAY = 24 * 60 * 60_000;

describe("daemon.json log limits", () => {
	it("adds json-file limits when nothing about logs is set", () => {
		const { config, changed } = mergeDaemonLogConfig({
			"live-restore": true,
			"default-address-pools": [{ base: "10.10.0.0/16", size: 24 }],
		});
		expect(changed).toBe(true);
		expect(config).toEqual({
			"live-restore": true,
			"default-address-pools": [{ base: "10.10.0.0/16", size: 24 }],
			"log-driver": "json-file",
			"log-opts": { "max-size": "50m", "max-file": "3" },
		});
	});

	it("never overwrites a log driver or options someone chose", () => {
		const journald = { "log-driver": "journald", "live-restore": true };
		expect(mergeDaemonLogConfig(journald)).toEqual({
			config: journald,
			changed: false,
		});
		const opts = { "log-opts": { "max-size": "10m" } };
		expect(mergeDaemonLogConfig(opts)).toEqual({
			config: opts,
			changed: false,
		});
	});

	it("only restarts Docker in setup when it was just installed", () => {
		const script = daemonLogScript(DEFAULT_LOG_LIMITS);
		expect(script).toContain(`has("log-driver") or has("log-opts")`);
		expect(script).toMatch(
			/if \[ "\$DOCKER_FRESH_INSTALL" = "1" \]; then\s+\$SUDO_CMD systemctl restart docker/,
		);
		expect(script).toContain("Dokploy does not restart it for you");
	});
});

describe("service log driver", () => {
	it("keeps the service's own driver", () => {
		expect(
			serviceLogDriver(
				{ Name: "loki", Options: { url: "x" } },
				DEFAULT_LOG_LIMITS,
			),
		).toEqual({ Name: "loki", Options: { url: "x" } });
	});

	it("uses the default limits only when the service sets no driver", () => {
		expect(serviceLogDriver(null, DEFAULT_LOG_LIMITS)).toEqual({
			Name: "json-file",
			Options: { "max-size": "50m", "max-file": "3" },
		});
		expect(
			serviceLogDriver({ Options: { a: "b" } }, { maxSizeMb: 20, maxFiles: 5 }),
		).toEqual({
			Name: "json-file",
			Options: { "max-size": "20m", "max-file": "5" },
		});
	});

	it("leaves logging to Docker when the default is off", () => {
		expect(
			serviceLogDriver(undefined, { maxSizeMb: 0, maxFiles: 3 }),
		).toBeUndefined();
		expect(serviceLogDriver(undefined, null)).toBeUndefined();
	});
});

describe("old Dokploy and Traefik images", () => {
	const image = (
		id: string,
		repository: string,
		tag: string,
		daysAgo: number,
	): PlatformImage => ({
		id,
		repository,
		tag,
		createdAt: Date.now() - daysAgo * DAY,
		sizeBytes: 500 * MB,
	});

	it("keeps the running image and the previous version", () => {
		const images = [
			image("d4", "ghcr.io/someone/dokploy", "v0.45.0", 1),
			image("d3", "ghcr.io/someone/dokploy", "v0.44.0", 8),
			image("d2", "ghcr.io/someone/dokploy", "v0.43.0", 15),
			image("d1", "dokploy/dokploy", "v0.25.0", 90),
			image("t3", "traefik", "v3.6", 2),
			image("t2", "traefik", "v3.5", 30),
			image("t1", "traefik", "v3.4", 60),
			image("x1", "nginx", "1", 100),
		];
		const removed = oldPlatformImages(images, new Set(["d4", "t2"]));
		expect(removed.map((row) => row.id)).toEqual(["d2", "d1"]);
	});

	it("never removes an image a container uses, even an old one", () => {
		const images = [
			image("new", "traefik", "v3.6", 1),
			image("old", "traefik", "v2.11", 400),
			image("mid", "traefik", "v3.0", 100),
		];
		const removed = oldPlatformImages(images, new Set(["new", "old"]));
		expect(removed).toEqual([]);
	});

	it("keeps the two newest when nothing runs them", () => {
		const images = [
			image("a", "ghcr.io/x/dokploy", "3", 1),
			image("b", "ghcr.io/x/dokploy", "2", 2),
			image("c", "ghcr.io/x/dokploy", "1", 3),
		];
		expect(oldPlatformImages(images, new Set()).map((row) => row.id)).toEqual([
			"c",
		]);
	});

	it("keeps a newer unused image and ignores other repositories", () => {
		const images = [
			image("next", "ghcr.io/x/dokploy", "next", 0),
			image("run", "ghcr.io/x/dokploy", "cur", 5),
			image("prev", "ghcr.io/x/dokploy", "prev", 10),
			image("app", "ghcr.io/x/dokploy-app", "1", 50),
		];
		const removed = oldPlatformImages(images, new Set(["run"]));
		expect(removed).toEqual([]);
	});
});

describe("disk forecast", () => {
	const total = 100 * GB;
	const series = (days: number, perDay: number, start: number, noise = 0) =>
		Array.from({ length: days * 4 + 1 }, (_, i) => ({
			at: i * (DAY / 4),
			usedBytes:
				start + (perDay * i) / 4 + (noise ? noise * Math.sin(i * 2.3) : 0),
		}));

	it("is hidden on a flat disk", () => {
		expect(forecastDisk(series(10, 0, 50 * GB), total).daysToFull).toBeNull();
	});

	it("gives days to full on a growing disk", () => {
		const forecast = forecastDisk(series(10, 1 * GB, 50 * GB), total);
		expect(forecast.bytesPerDay).toBeCloseTo(GB, -3);
		expect(forecast.daysToFull).toBe(40);
	});

	it("is hidden on a shrinking disk", () => {
		const forecast = forecastDisk(series(10, -1 * GB, 70 * GB), total);
		expect(forecast.bytesPerDay).toBeLessThan(0);
		expect(forecast.daysToFull).toBeNull();
	});

	it("ignores noise around a flat line but sees a trend through noise", () => {
		expect(
			forecastDisk(series(14, 0, 50 * GB, 3 * GB), total).daysToFull,
		).toBeNull();
		const noisy = forecastDisk(series(14, 2 * GB, 40 * GB, 1 * GB), total);
		expect(noisy.daysToFull).not.toBeNull();
		expect(noisy.daysToFull).toBeGreaterThanOrEqual(14);
		expect(noisy.daysToFull).toBeLessThanOrEqual(18);
	});

	it("needs at least two days of readings", () => {
		expect(
			forecastDisk(series(1, 5 * GB, 50 * GB), total).daysToFull,
		).toBeNull();
		expect(forecastDisk([], total).daysToFull).toBeNull();
	});
});

describe("growth and inventory", () => {
	it("lists what grew, biggest first", () => {
		expect(
			topGrowers(
				{ volumes: 10, images: 50, containerLogs: 5, journal: 3 },
				{ volumes: 30, images: 40, containerLogs: 6, journal: 3 },
			),
		).toEqual([
			{ category: "volumes", bytes: 20 },
			{ category: "containerLogs", bytes: 1 },
		]);
	});

	it("finds services scaled to zero for 30 days", () => {
		const now = Date.parse("2026-12-12T00:00:00Z");
		const rows = parseServiceInventory(
			[
				"old-app-abc123|0|2026-10-01 10:00:00.123 +0000 UTC|",
				"new-app-abc123|0|2026-12-01 10:00:00 +0000 UTC|json-file",
				"live-app-abc123|2|2026-01-01 10:00:00 +0000 UTC|",
				"global-abc123|-|2026-01-01 10:00:00 +0000 UTC|",
			].join("\n"),
		);
		expect(rows.map((row) => row.logDriver)).toEqual([
			null,
			"json-file",
			null,
			null,
		]);
		expect(longStopped(rows, now).map((row) => row.name)).toEqual([
			"old-app-abc123",
		]);
	});

	it("reads acme.json certificates from every resolver", () => {
		const pem = "-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----\n";
		const json = JSON.stringify({
			letsencrypt: {
				Certificates: [{ certificate: Buffer.from(pem).toString("base64") }],
			},
			other: { Certificates: null },
		});
		expect(acmeCertificates(json)).toEqual([pem]);
		expect(acmeCertificates("not json")).toEqual([]);
	});
});

describe("backup staleness", () => {
	const now = Date.parse("2026-12-12T12:00:00Z");

	it("is stale with no successful backup at all", () => {
		expect(backupStale(null, now)).toBe(true);
	});

	it("is fresh inside 48 hours and stale after", () => {
		expect(BACKUP_STALE_HOURS).toBe(48);
		expect(backupStale(new Date(now - 47 * 3_600_000), now)).toBe(false);
		expect(backupStale(new Date(now - 49 * 3_600_000).toISOString(), now)).toBe(
			true,
		);
	});
});

describe("right-sizing", () => {
	const week = (bytes: number, count = 336) =>
		Array.from({ length: count }, (_, i) => bytes + (i % 10) * MB);

	it("suggests p95 x 1.5 rounded for an oversized service", () => {
		const result = rightsize({
			limitBytes: 2 * GB,
			reservationBytes: 1 * GB,
			samples: week(200 * MB),
			spanDays: 7,
		});
		expect(result?.reason).toBe("oversized");
		expect(result?.p95Bytes).toBe(209 * MB);
		expect(result?.suggestedBytes).toBe(320 * MB);
		expect(result?.currentBytes).toBe(GB);
	});

	it("leaves a service using 30% or more alone", () => {
		expect(
			rightsize({
				limitBytes: null,
				reservationBytes: 1 * GB,
				samples: week(320 * MB),
				spanDays: 7,
			}),
		).toBeNull();
	});

	it("sizes a service with no limits", () => {
		const result = rightsize({
			limitBytes: null,
			reservationBytes: null,
			samples: week(900 * MB),
			spanDays: 7.5,
		});
		expect(result?.reason).toBe("no-limit");
		expect(result?.suggestedBytes).toBe(1536 * MB);
	});

	it("waits for a full week of samples", () => {
		expect(
			rightsize({
				limitBytes: null,
				reservationBytes: null,
				samples: week(100 * MB),
				spanDays: 3,
			}),
		).toBeNull();
		expect(
			rightsize({
				limitBytes: null,
				reservationBytes: null,
				samples: week(100 * MB, 10),
				spanDays: 7,
			}),
		).toBeNull();
	});

	it("rounds and parses the way docker stats prints", () => {
		expect(suggestedMemory(10 * MB)).toBe(64 * MB);
		expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
		expect(parseMemoryUsage("312.5MiB / 1.5GiB")).toBe(Math.round(312.5 * MB));
		expect(parseMemoryUsage("1.25GiB / 2GiB")).toBe(Math.round(1.25 * GB));
		expect(serviceOfContainer("my-app-abc123.1.x7f9k2")).toBe("my-app-abc123");
	});
});

describe("container log trim", () => {
	const live = (container: number, mb: number) => ({
		container,
		n: 0,
		bytes: mb * MB,
	});
	const rotated = (container: number, n: number, mb: number) => ({
		container,
		n,
		bytes: mb * MB,
	});

	it("keeps Docker's own rotation: 50 MB × 3 files under the default 150 MB cap", () => {
		const mb = 1024 * 1024;
		const files = [
			{ container: 1, n: 0, bytes: 40 * mb },
			{ container: 1, n: 1, bytes: 50 * mb },
			{ container: 1, n: 2, bytes: 50 * mb },
		];
		expect(containerLogTrimPlan(files, 150).freeBytes).toBe(0);
		expect(containerLogTrimScript("/var/lib/docker", 150)).toContain(
			': >"$f" && cat "$t" >>"$f"',
		);
	});

	it("keeps the newest half of a live log over the cap", () => {
		expect(containerLogTrimPlan([live(1, 3500), live(2, 10)], 50)).toEqual({
			totalBytes: 3510 * MB,
			freeBytes: 3475 * MB,
			files: 1,
		});
	});

	it("leaves logs at or under the cap alone", () => {
		expect(containerLogTrimPlan([live(1, 50), live(2, 1)], 50)).toEqual({
			totalBytes: 51 * MB,
			freeBytes: 0,
			files: 0,
		});
	});

	it("removes the oldest rotated files until the container fits", () => {
		const plan = containerLogTrimPlan(
			[live(1, 30), rotated(1, 1, 30), rotated(1, 2, 30), rotated(1, 3, 30)],
			50,
		);
		// 120 MB: .3 and .2 go, .1 and the live log stay at 60 MB, still over
		// the cap, so .1 goes too.
		expect(plan).toEqual({
			totalBytes: 120 * MB,
			freeBytes: 90 * MB,
			files: 3,
		});
		const fits = containerLogTrimPlan(
			[live(1, 10), rotated(1, 1, 20), rotated(1, 2, 30)],
			50,
		);
		expect(fits).toEqual({ totalBytes: 60 * MB, freeBytes: 30 * MB, files: 1 });
	});

	it("counts each container on its own", () => {
		const plan = containerLogTrimPlan(
			[live(1, 40), rotated(1, 1, 40), live(2, 40)],
			50,
		);
		expect(plan.freeBytes).toBe(40 * MB);
		expect(plan.files).toBe(1);
	});

	it("does nothing with the cap off", () => {
		expect(containerLogTrimPlan([live(1, 3500)], 0)).toEqual({
			totalBytes: 3500 * MB,
			freeBytes: 0,
			files: 0,
		});
	});

	it("parses the inventory and the daemon state", () => {
		expect(
			parseContainerLogInventory(
				"1 0 1024\n1 2 300\n2 0 7\nnoise here\ndaemon capped\n",
			),
		).toEqual({
			files: [
				{ container: 1, n: 0, bytes: 1024 },
				{ container: 1, n: 2, bytes: 300 },
				{ container: 2, n: 0, bytes: 7 },
			],
			daemon: "capped",
		});
		expect(parseContainerLogInventory("")).toEqual({
			files: [],
			daemon: null,
		});
	});

	it("reads the Docker data dir or falls back", () => {
		expect(parseDockerRoot("/data/docker\n")).toBe("/data/docker");
		expect(parseDockerRoot("/srv/docker/")).toBe("/srv/docker");
		expect(parseDockerRoot("")).toBe("/var/lib/docker");
		expect(parseDockerRoot("Cannot connect to the Docker daemon")).toBe(
			"/var/lib/docker",
		);
	});

	it("quotes the data dir and only lists json logs", () => {
		const script = containerLogInventoryScript("/data/it's docker");
		expect(script).toContain(`root='/data/it'\\''s docker'`);
		expect(script).toContain(`for d in "$root"/containers/*/; do`);
		expect(script).toContain(`"$d"*-json.log "$d"*-json.log.*`);
		expect(script).toContain('echo "daemon $c"');
	});

	it("rewrites the live log in place and never moves it", () => {
		const script = containerLogTrimScript("/var/lib/docker", 50);
		expect(script).toContain(`cap=${50 * MB}`);
		expect(script).toContain("keep=$((cap / 2))");
		// Drops the cut first line, then truncates and appends like Docker does.
		expect(script).toContain(`tail -c "$keep" "$f" | tail -n +2 >"$t"`);
		expect(script).toContain(`: >"$f" && cat "$t" >>"$f"`);
		expect(script).not.toMatch(/\bmv\b/);
		expect(script).toContain(`"$d"*-json.log."$n" "$d"*-json.log."$n".gz`);
	});

	it("keeps going past a log it can't trim but fails the step", () => {
		const script = containerLogTrimScript("/var/lib/docker", 50);
		expect(script).toContain("t=$(mktemp) || { failed=1; continue; }");
		expect(script).toMatch(/\[ "\$failed" = 0 \] \|\| \{[^}]*exit 1; \}/);
	});

	it("stops right away with the cap off", () => {
		expect(containerLogTrimScript("/var/lib/docker", 0)).toContain("cap=0");
	});
});

describe("capping logs in daemon.json", () => {
	it("never restarts Docker and never overwrites log settings", () => {
		const script = capDaemonLogsScript(DEFAULT_LOG_LIMITS);
		expect(script).not.toMatch(/restart/);
		expect(script).toContain(`has("log-driver") or has("log-opts")`);
		expect(script).toContain(
			`'{"log-driver":"json-file","log-opts":{"max-size":"50m","max-file":"3"}}'`,
		);
		expect(script).toContain(`jq -e 'type == "object"'`);
		// Built beside it with the same owner and mode, then moved over it.
		expect(script).toContain(`t=$(mktemp "$f.XXXXXX")`);
		expect(script).toContain(`cp -p "$f" "$t"`);
		expect(script).toContain(`mv -f "$t" "$f"`);
		expect(script).not.toContain(`cat "$t" >"$f"`);
	});

	it("reports each state and treats anything else as failed", () => {
		expect(parseDaemonCapState("added\n")).toBe("added");
		expect(parseDaemonCapState("already")).toBe("already");
		expect(parseDaemonCapState("invalid")).toBe("invalid");
		expect(parseDaemonCapState("nojq")).toBe("nojq");
		expect(parseDaemonCapState("permission denied")).toBe("failed");
		expect(parseDaemonCapState("")).toBe("failed");
	});
});

describe("container logs per container", () => {
	const id = "a".repeat(64);

	it("reads one line per container and skips anything else", () => {
		expect(
			parseContainerLogList(
				`${id} 5242880 3\nnot-an-id 12 1\n${"b".repeat(64)} x 1\n`,
			),
		).toEqual([{ id, bytes: 5242880, files: 3 }]);
	});

	it("only touches valid container ids", () => {
		const script = containerLogShrinkScript(
			"/var/lib/docker",
			[id, "../etc", "$(reboot)"],
			0,
		);
		expect(script).toContain(`for id in ${id}; do`);
		expect(script).not.toContain("reboot");
		expect(script).not.toContain("../etc");
		expect(containerLogShrinkScript("/var/lib/docker", ["bad"], 0)).toContain(
			"for id in none; do",
		);
	});

	it("keeps the newest bytes and appends back so Docker keeps its file", () => {
		const script = containerLogShrinkScript(
			"/var/lib/docker",
			[id],
			10 * 1024 * 1024,
		);
		expect(script).toContain("keep=10485760");
		expect(script).toContain(': >"$f" && cat "$t" >>"$f"');
	});

	it("generates valid shell", () => {
		for (const script of [
			containerLogListScript("/var/lib/docker"),
			containerLogShrinkScript("/var/lib/docker", [id], 0),
		]) {
			expect(() => execFileSync("sh", ["-n", "-c", script])).not.toThrow();
		}
	});

	it("reads the freed bytes", () => {
		expect(parseFreed("freed 2048\n")).toBe(2048);
		expect(parseFreed("")).toBe(0);
	});
});
