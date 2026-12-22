import {
	addPeak,
	parsePeak,
	planMemoryGb,
	profileKey,
} from "@dokploy/server/services/abhash/ci/memory-profile";
import {
	cpuWait,
	memoryWait,
	pickCiTarget,
} from "@dokploy/server/services/abhash/ci/placement";
import {
	launchRunnerScript,
	memSamplerScript,
	parkScript,
	peakScript,
} from "@dokploy/server/services/abhash/ci/runner";
import { describe, expect, it } from "vitest";

const GB = 1024 ** 3;

describe("memory profiles", () => {
	it("gives shards and matrix entries of one job a single profile", () => {
		expect(
			profileKey("SAITS/Portfolio", "playwright E2E on ch and de, shard 1/2"),
		).toBe(
			profileKey("saits/portfolio", "playwright E2E on ch and de, shard 2/2"),
		);
		expect(profileKey("a/b", "trivy web")).not.toBe(
			profileKey("a/b", "trivy docling"),
		);
	});

	it("plans a job never seen at half its size, at least 3 GB", () => {
		expect(planMemoryGb(undefined, 16)).toEqual({ gb: 8, learned: false });
		expect(planMemoryGb(undefined, 8)).toEqual({ gb: 4, learned: false });
		expect(planMemoryGb(undefined, 3)).toEqual({ gb: 3, learned: false });
	});

	it("plans a known job at its recent peak plus a margin, never above its size", () => {
		const at = new Date().toISOString();
		expect(planMemoryGb({ peaks: [5.6], at }, 16)).toEqual({
			gb: 7.5,
			learned: true,
		});
		// One heavy run among the last five decides.
		expect(planMemoryGb({ peaks: [1, 1, 4, 1, 1], at }, 16).gb).toBe(5.5);
		expect(planMemoryGb({ peaks: [15], at }, 16).gb).toBe(16);
		expect(planMemoryGb({ peaks: [0.2], at }, 16).gb).toBe(1);
	});

	it("keeps the last eight peaks and forgets profiles unused for a month", () => {
		const now = Date.parse("2026-12-22T12:00:00Z");
		let p = addPeak(
			{ old: { peaks: [3], at: "2026-11-01T00:00:00Z" } },
			"k",
			1,
			now,
		);
		expect(p.old).toBeUndefined();
		for (let i = 2; i <= 10; i++) p = addPeak(p, "k", i, now);
		expect(p.k?.peaks).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
	});

	it("adds the runner's and the daemon's peak, and needs the runner's", () => {
		expect(parsePeak(`${4 * GB} ${1 * GB}\n`)).toBe(5);
		expect(parsePeak(`0 ${2 * GB}`)).toBe(null);
		expect(parsePeak("")).toBe(null);
	});
});

describe("packing by planned memory", () => {
	const build = {
		id: "__local__",
		name: "saits-build",
		running: 1,
		pressure: { diskPercent: 26, memPercent: 14, loadPerCore: 0.4 },
		shape: { arch: "x64" as const, cpus: 8, memoryGb: 31 },
	};
	const e2e = { cpus: 8, memoryGb: 16, arch: null, label: "dokploy-8cpu" };

	it("starts a second 8-CPU job next to one that peaks at 6 GB (22.12)", () => {
		// What happened on 22.12: one Playwright shard running, 29 GB free,
		// and nine jobs waiting because the label promised 16 GB each.
		const choice = pickCiTarget({
			candidates: [{ ...build, reservedGb: 8, availableGb: 26 }],
			maxPerServer: 9,
			maxTotal: 9,
			size: e2e,
			planGb: 8,
		});
		expect(choice).toEqual({ target: "__local__", name: "saits-build" });
	});

	it("still waits when the planned peaks don't fit", () => {
		expect(
			memoryWait({ ...build, reservedGb: 22, availableGb: 20 }, 6),
		).toMatch(/may use 22 GB of 27 GB at their peak/);
	});

	it("waits when the memory free right now is too little, whatever the plans say", () => {
		expect(memoryWait({ ...build, reservedGb: 4, availableGb: 6 }, 5)).toBe(
			"Waiting for memory: saits-build has 6 GB free right now, this job may use up to 5 GB",
		);
		expect(memoryWait({ ...build, reservedGb: 4, availableGb: null }, 5)).toBe(
			null,
		);
	});

	it("holds new jobs back while the CPUs are overloaded, never the first", () => {
		const hot = {
			...build,
			pressure: { ...build.pressure, loadPerCore: 2 },
		};
		expect(cpuWait(hot)).toMatch(/load of 2 per core/);
		expect(cpuWait({ ...hot, running: 0 })).toBe(null);
		expect(
			pickCiTarget({
				candidates: [{ ...hot, reservedGb: 4, availableGb: 20 }],
				maxPerServer: 9,
				maxTotal: 9,
				size: e2e,
				planGb: 4,
			}),
		).toEqual({
			wait: "Waiting for CPU: saits-build has a load of 2 per core",
		});
	});

	it("prefers the server holding the repository's parked daemon", () => {
		const other = { ...build, id: "s2", name: "other", running: 0 };
		const choice = pickCiTarget({
			candidates: [
				{ ...other, reservedGb: 0, availableGb: 30 },
				{ ...build, running: 3, reservedGb: 9, availableGb: 20 },
			],
			maxPerServer: 9,
			maxTotal: 9,
			size: e2e,
			planGb: 4,
			prefer: "__local__",
		});
		expect(choice).toEqual({ target: "__local__", name: "saits-build" });
	});
});

describe("reusing a finished job's daemon", () => {
	const spec = {
		jobId: "42",
		repo: "acme/erp",
		jitConfig: "abc",
		cpus: 8,
		memoryGb: 16,
		runnerImage: "ghcr.io/actions/actions-runner:latest",
		dockerImage: "docker:dind",
		cacheVolume: "dokploy-ci-cache-acme-erp-12345678",
		policy: { buildCacheGb: 20, buildCacheAgeHours: 72 } as never,
	};

	it("starts only the runner, in the parked slot, resized to the job", () => {
		const script = launchRunnerScript({ ...spec, reuseSlot: "41" });
		expect(script).not.toContain("--privileged");
		expect(script).not.toContain("docker network create");
		expect(script).toContain(
			"docker exec dokploy-ci-41-docker docker info >/dev/null 2>&1 || {",
		);
		expect(script).toContain(
			"docker update --cpus 8 --memory 17408m --memory-swap 17408m dokploy-ci-41-docker",
		);
		expect(script).toContain("--network container:dokploy-ci-41-docker");
		// The runner takes the tool cache the daemon already mounts.
		expect(script).toMatch(/tools=\$\(docker inspect .*dokploy-ci-41-docker\)/);
		expect(script).not.toMatch(/for t in .*docker ps -q --filter volume/);
	});

	it("measures real memory, not page cache, and leaves it when the runner exits", () => {
		const script = launchRunnerScript(spec);
		expect(script).not.toContain("memory.peak");
		expect(memSamplerScript()).toContain("/^(anon|shmem|kernel) /");
		expect(script).toContain(
			"cat /tmp/dokploy-mem-max > /home/runner/_work/.dokploy-mem-peak",
		);
		expect(peakScript("42")).toContain(
			"docker exec dokploy-ci-42-docker cat /tmp/dokploy-mem-max",
		);
	});

	it("starts the daemon's sampler afresh for every job, reused daemons too", () => {
		for (const script of [
			launchRunnerScript(spec),
			launchRunnerScript({ ...spec, reuseSlot: "41" }),
		]) {
			const sampler = script
				.split("\n")
				.findIndex(
					(l) =>
						l.startsWith("docker exec -d") && l.includes("dokploy-mem.pid"),
				);
			const runner = script
				.split("\n")
				.findIndex((l) => /^docker run -d --rm --name dokploy-ci-4\d /.test(l));
			expect(sampler).toBeGreaterThan(-1);
			expect(sampler).toBeLessThan(runner);
		}
		expect(memSamplerScript()).toMatch(/^kill \$\(cat \/tmp\/dokploy-mem\.pid/);
	});

	it("cleans the daemon and workspace but keeps the caches when parking", () => {
		const script = parkScript("42");
		expect(script).toContain(
			"docker rm -f -v dokploy-ci-42 dokploy-ci-42-debug",
		);
		expect(script).toContain("docker network prune -f");
		// Anonymous volumes only: named ones (buildx state, compose data) are cache.
		expect(script).toContain("docker volume prune -f");
		expect(script).not.toContain("volume prune -af");
		expect(script).toContain("! -name _tool");
		expect(script).toMatch(/echo parked/);
	});
});
