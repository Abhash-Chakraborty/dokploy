import {
	ciSettingsSchema,
	DIND_ARGS,
	keepForDebugScript,
	launchRunnerScript,
	parseCacheReport,
	parseCiLeftovers,
	RUNNER_GONE_REASON,
	reconcileCandidates,
	shouldListRunJobs,
	startVerdict,
	stickyVolumes,
	warmSlotScript,
} from "@dokploy/server/services/abhash/ci";
import { renderDockerChain } from "@dokploy/server/services/abhash/firewall/render";
import { describe, expect, it } from "vitest";

const now = Date.parse("2026-12-14T10:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

const job = (over: Record<string, unknown>) => ({
	id: "151474870459",
	repo: "acme/web",
	githubId: "gh-1",
	status: "running" as const,
	reason: null as string | null,
	queuedAt: ago(120),
	finishedAt: null as string | null,
	...over,
});

describe("reconciling with GitHub", () => {
	it("checks runner records GitHub may have finished, and guesses the sweep made", () => {
		const picked = reconcileCandidates({
			jobs: [
				job({ id: "1", status: "running" }),
				job({ id: "2", status: "queued" }),
				job({ id: "3", status: "waiting" }),
				job({
					id: "4",
					status: "error",
					reason: RUNNER_GONE_REASON,
					finishedAt: ago(60),
				}),
				job({ id: "5", status: "succeeded", finishedAt: ago(10) }),
				job({ id: "6", status: "error", reason: "Something else" }),
			],
			history: [],
			lastChecked: new Map(),
			now,
		});
		expect(picked.map((c) => c.jobId).sort()).toEqual([1, 2, 3, 4]);
	});

	it("checks history rows still marked running, superseded attempts included", () => {
		const picked = reconcileCandidates({
			jobs: [],
			history: [
				{
					jobId: 151474870459,
					repo: "acme/web",
					githubId: "gh-1",
					status: "in_progress",
					createdAt: new Date(ago(120)),
				},
				{
					jobId: 151514326291,
					repo: "acme/web",
					githubId: "gh-1",
					status: "completed",
					createdAt: new Date(ago(60)),
				},
				{
					jobId: 9,
					repo: "acme/web",
					githubId: null,
					status: "queued",
					createdAt: new Date(ago(60)),
				},
			],
			lastChecked: new Map(),
			now,
		});
		expect(picked).toEqual([
			{ jobId: 151474870459, repo: "acme/web", githubId: "gh-1" },
		]);
	});

	it("leaves fresh jobs to the poll and checks each at most once a minute", () => {
		const picked = reconcileCandidates({
			jobs: [
				job({ id: "1", queuedAt: ago(0.5) }),
				job({ id: "2" }),
				job({ id: "3" }),
			],
			history: [],
			lastChecked: new Map([
				[2, now - 30_000],
				[3, now - 90_000],
			]),
			now,
		});
		expect(picked.map((c) => c.jobId)).toEqual([3]);
	});

	it("checks the least recently checked first, up to the limit", () => {
		const picked = reconcileCandidates({
			jobs: [job({ id: "1" }), job({ id: "2" }), job({ id: "3" })],
			history: [],
			lastChecked: new Map([
				[1, now - 70_000],
				[2, now - 600_000],
			]),
			now,
			limit: 2,
		});
		expect(picked.map((c) => c.jobId)).toEqual([3, 2]);
	});
});

describe("listing a run's jobs", () => {
	it("lists new, queued and changed runs at once and the rest every 15 s", () => {
		const last = { at: now - 5_000, updatedAt: "a" };
		expect(shouldListRunJobs({ run: null, last: undefined, now })).toBe(true);
		expect(
			shouldListRunJobs({
				run: { status: "queued", updated_at: "a" },
				last,
				now,
			}),
		).toBe(true);
		expect(
			shouldListRunJobs({
				run: { status: "in_progress", updated_at: "b" },
				last,
				now,
			}),
		).toBe(true);
		expect(
			shouldListRunJobs({
				run: { status: "in_progress", updated_at: "a" },
				last,
				now,
			}),
		).toBe(false);
		expect(
			shouldListRunJobs({
				run: { status: "in_progress", updated_at: "a" },
				last: { at: now - 16_000, updatedAt: "a" },
				now,
			}),
		).toBe(true);
	});
});

describe("start watchdog", () => {
	const base = {
		status: "waiting" as const,
		launchedAt: ago(6),
		queuedAt: ago(7),
		attempts: 1,
	};

	it("gives a runner that never started its job one retry, then fails it", () => {
		expect(
			startVerdict({
				job: base,
				now,
				startMinutes: 5,
				daemonPresent: true,
			}),
		).toMatchObject({ action: "retry" });
		expect(
			startVerdict({
				job: { ...base, attempts: 2 },
				now,
				startMinutes: 5,
				daemonPresent: true,
			}),
		).toMatchObject({ action: "fail", status: "error" });
	});

	it("retries at once when the job's Docker daemon died", () => {
		const verdict = startVerdict({
			job: { ...base, launchedAt: ago(3) },
			now,
			startMinutes: 5,
			daemonPresent: false,
		});
		expect(verdict).toMatchObject({ action: "retry" });
		expect(verdict && "reason" in verdict && verdict.reason).toContain(
			"Docker daemon",
		);
	});

	it("leaves runners alone while they are inside the limit or running", () => {
		expect(
			startVerdict({
				job: { ...base, launchedAt: ago(2) },
				now,
				startMinutes: 5,
				daemonPresent: true,
			}),
		).toBeNull();
		expect(
			startVerdict({
				job: { ...base, status: "running" },
				now,
				startMinutes: 5,
				daemonPresent: true,
			}),
		).toBeNull();
	});

	it("catches a launch that hangs", () => {
		expect(
			startVerdict({
				job: { ...base, status: "starting", launchedAt: ago(11) },
				now,
				startMinutes: 5,
				daemonPresent: null,
			}),
		).toMatchObject({ action: "retry" });
	});

	it("has defaults for the new limits", () => {
		const settings = ciSettingsSchema.parse({});
		expect(settings.startTimeoutMinutes).toBe(5);
		expect(settings.queueTimeoutMinutes).toBe(120);
	});
});

const spec = {
	jobId: "42",
	repo: "acme/web",
	jitConfig: "abc",
	cpus: 2,
	memoryGb: 4,
	runnerImage: "ghcr.io/actions/actions-runner:latest",
	dockerImage: "docker:dind",
	cacheVolume: "dokploy-ci-cache-acme-web-1234abcd",
	policy: { imageAgeHours: 72, buildCacheGb: 10, buildCacheAgeHours: 168 },
};

describe("runner start", () => {
	const script = launchRunnerScript(spec);
	const lines = script.split("\n");

	it("starts the daemon without dockerd's 15 s TLS warning pause, behind the mirror", () => {
		expect(DIND_ARGS).toContain("--tls=false");
		expect(DIND_ARGS).toContain(
			"--registry-mirror=http://registry-mirror:5000",
		);
		const daemon = lines.find((l) => l.includes("--name dokploy-ci-42-docker"));
		expect(daemon).toContain(DIND_ARGS);
		expect(script).toContain(
			"docker network connect --alias registry-mirror dokploy-ci-42",
		);
		expect(
			warmSlotScript({
				slot: "w1",
				organizationId: "org",
				cpus: 2,
				memoryGb: 4,
				dockerImage: "docker:dind",
			}),
		).toContain(DIND_ARGS);
	});

	it("starts without the shared cache when something still holds it", () => {
		expect(script).toContain(
			`[ -z "$(docker ps -q --filter volume=${spec.cacheVolume})" ] && data_root="-v ${spec.cacheVolume}:/var/lib/docker"`,
		);
		const daemon = lines.find((l) => l.includes("--name dokploy-ci-42-docker"));
		expect(daemon).toContain("$data_root");
	});

	it("trims the cache after the runner started, keeping tagged images", () => {
		const runner = lines.findIndex((l) => l.includes("--name dokploy-ci-42 "));
		const trim = lines.findIndex(
			(l) => l.includes("docker exec -d") && l.includes("data_root"),
		);
		expect(runner).toBeGreaterThan(-1);
		expect(trim).toBeGreaterThan(runner);
		expect(script).not.toContain("image prune --all");
	});

	it("shares package caches even when the Docker cache is taken", () => {
		const second = launchRunnerScript({
			...spec,
			cacheVolume: null,
			stickyVolume: spec.cacheVolume,
		});
		expect(second).not.toContain(":/var/lib/docker");
		expect(second).toContain(
			`${stickyVolumes(spec.cacheVolume).home}:/home/runner/.cache`,
		);
		expect(second).toContain("BUN_INSTALL_CACHE_DIR=/home/runner/.cache/bun");
		const none = launchRunnerScript({
			...spec,
			cacheVolume: null,
			stickyVolume: null,
		});
		expect(none).not.toContain("/home/runner/.cache");
	});
});

describe("kept failed jobs", () => {
	it("hand the shared cache back by restarting their daemon without it", () => {
		const script = keepForDebugScript({
			slot: "42",
			repo: "acme/web",
			runnerImage: "ghcr.io/actions/actions-runner:latest",
			cpus: 2,
			memoryGb: 4,
			minutes: 30,
			dockerImage: "docker:dind",
		});
		const lines = script.split("\n");
		const stop = lines.findIndex((l) =>
			l.includes("docker stop -t 20 dokploy-ci-42-docker"),
		);
		const restart = lines.findIndex(
			(l) => l.includes("--name dokploy-ci-42-docker") && l.includes("run -d"),
		);
		expect(stop).toBeGreaterThan(-1);
		expect(restart).toBeGreaterThan(stop);
		expect(lines[restart]).not.toContain("/var/lib/docker");
		expect(lines[restart]).toContain("--network-alias docker");
		expect(script).toContain("--name dokploy-ci-42-debug");
	});
});

describe("cleanup reports", () => {
	it("finds leftover networks and work volumes by job id", () => {
		expect([...parseCiLeftovers("42\n\nw17000\nnot-a-job\n42\n")]).toEqual([
			"42",
			"w17000",
		]);
	});

	it("reads what the cache prune did", () => {
		expect(
			parseCacheReport(
				[
					"cache dokploy-ci-cache-a 1024 kept",
					"cache dokploy-ci-cache-b busy",
					"cache dokploy-ci-cache-c 99 removed",
					"Removed 1 CI caches",
				].join("\n"),
			),
		).toEqual([
			{ volume: "dokploy-ci-cache-a", kb: 1024, state: "kept" },
			{ volume: "dokploy-ci-cache-b", kb: null, state: "busy" },
			{ volume: "dokploy-ci-cache-c", kb: 99, state: "removed" },
		]);
	});
});

describe("firewall and container traffic", () => {
	it("only blocks connections NATed to a published port", () => {
		const block = renderDockerChain([
			{
				chain: "docker",
				action: "allow",
				from: "100.64.0.0/10",
				port: "3000",
				protocol: "tcp",
				origin: "kept:tcp-3000",
			},
		] as Parameters<typeof renderDockerChain>[0]);
		const drop = block.split("\n").find((l) => l.includes("default-deny"));
		expect(drop).toContain(
			"--ctstate NEW -m conntrack --ctstate DNAT --ctorigdstport 3000 -j DROP",
		);
	});
});
