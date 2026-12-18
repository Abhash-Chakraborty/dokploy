import {
	decideWorkflowJob,
	type WorkflowJobPayload,
} from "@dokploy/server/services/abhash/ci/decide";
import { maskLiveLog } from "@dokploy/server/services/abhash/ci/log-store";
import {
	pickCiTarget,
	repoLimitReason,
	sweepVerdict,
	warmPoolDelta,
} from "@dokploy/server/services/abhash/ci/placement";
import {
	ACTIONS_CACHE_IMAGE,
	ACTIONS_CACHE_URL,
	cacheVolumeName,
	clearCacheScript,
	ensureActionsCacheScript,
	idleWarmSlots,
	keepForDebugScript,
	launchRunnerScript,
	liveLogScript,
	parseCiSlots,
	stickyVolumes,
	teardownScript,
	toolCacheVolumes,
	warmSlotId,
	warmSlotScript,
} from "@dokploy/server/services/abhash/ci/runner";
import { ciSettingsSchema } from "@dokploy/server/services/abhash/ci/settings";
import {
	parseCiSize,
	parseServerShape,
	sizeMismatch,
} from "@dokploy/server/services/abhash/ci/sizes";
import { describe, expect, it } from "vitest";

const defaults = { cpus: 2, memoryGb: 4 };

describe("runner sizes", () => {
	it("maps size labels to CPU and memory", () => {
		expect(
			parseCiSize(["self-hosted", "dokploy", "dokploy-4cpu"], defaults),
		).toMatchObject({
			cpus: 4,
			memoryGb: 8,
			arch: null,
			label: "dokploy-4cpu",
		});
		expect(
			parseCiSize(["self-hosted", "dokploy", "Dokploy-8CPU"], defaults),
		).toMatchObject({ cpus: 8, memoryGb: 16 });
		expect(
			parseCiSize(["self-hosted", "dokploy"], { cpus: 3, memoryGb: 6 }),
		).toMatchObject({ cpus: 3, memoryGb: 6, label: null, labels: [] });
	});

	it("reads the architecture from dokploy-arm, dokploy-x64 and GitHub's own labels", () => {
		expect(parseCiSize(["dokploy-arm"], defaults)).toMatchObject({
			arch: "arm64",
			labels: ["dokploy-arm"],
		});
		expect(parseCiSize(["x64"], defaults)).toMatchObject({
			arch: "x64",
			labels: [],
		});
	});

	it("rejects contradicting labels", () => {
		expect(
			parseCiSize(["dokploy-2cpu", "dokploy-8cpu"], defaults),
		).toHaveProperty("error");
		expect(parseCiSize(["dokploy-arm", "x64"], defaults)).toHaveProperty(
			"error",
		);
	});

	it("lets the webhook queue sized jobs and skip contradicting ones", () => {
		const queued = (labels: string[]): WorkflowJobPayload => ({
			action: "queued",
			workflow_job: { id: 1, run_id: 2, labels },
			repository: { full_name: "acme/web" },
		});
		const decide = (labels: string[]) =>
			decideWorkflowJob({
				payload: queued(labels),
				settings: { enabled: true },
				repo: { allowForks: false },
				fromFork: false,
			});
		expect(
			decide(["self-hosted", "dokploy", "dokploy-4cpu", "dokploy-arm"]),
		).toEqual({
			kind: "queue",
		});
		expect(
			decide(["self-hosted", "dokploy", "dokploy-2cpu", "dokploy-4cpu"]),
		).toMatchObject({
			kind: "skip",
		});
	});

	it("reads a server's shape and says why a size can't fit", () => {
		const arm = parseServerShape("aarch64\n4\n12000000\n");
		expect(arm).toMatchObject({ arch: "arm64", cpus: 4 });
		expect(parseServerShape("x86_64\n16\n65000000")?.arch).toBe("x64");
		expect(parseServerShape("garbage")).toBeNull();
		expect(sizeMismatch({ cpus: 8, memoryGb: 16, arch: null }, arm)).toBe(
			"it has 4 CPUs",
		);
		expect(sizeMismatch({ cpus: 2, memoryGb: 4, arch: "x64" }, arm)).toContain(
			"not x64",
		);
		expect(
			sizeMismatch({ cpus: 2, memoryGb: 4, arch: "arm64" }, arm),
		).toBeNull();
		expect(sizeMismatch({ cpus: 2, memoryGb: 4, arch: null }, null)).toBeNull();
		expect(
			sizeMismatch({ cpus: 2, memoryGb: 4, arch: "arm64" }, null),
		).not.toBeNull();
	});
});

describe("placement with sizes", () => {
	const calm = { diskPercent: 30, memPercent: 30, loadPerCore: 0.1 };
	const small = {
		id: "small",
		name: "Small",
		pressure: calm,
		running: 0,
		shape: { arch: "x64" as const, cpus: 4, memoryGb: 16 },
	};
	const big = {
		id: "big",
		name: "Big",
		pressure: { ...calm, memPercent: 70 },
		running: 0,
		shape: { arch: "arm64" as const, cpus: 16, memoryGb: 64 },
	};
	const size = (cpus: number, arch: "x64" | "arm64" | null = null) => ({
		cpus,
		memoryGb: cpus * 2,
		arch,
		label: `dokploy-${cpus}cpu`,
	});

	it("only places a job where its size fits", () => {
		expect(
			pickCiTarget({
				candidates: [small, big],
				maxPerServer: 2,
				maxTotal: 4,
				size: size(8),
			}),
		).toEqual({ target: "big", name: "Big" });
		expect(
			pickCiTarget({
				candidates: [small, big],
				maxPerServer: 2,
				maxTotal: 4,
				size: size(2, "x64"),
			}),
		).toEqual({ target: "small", name: "Small" });
	});

	it("refuses a size no server can ever run, and says why", () => {
		const choice = pickCiTarget({
			candidates: [small],
			maxPerServer: 2,
			maxTotal: 4,
			size: size(8),
		});
		expect(choice).toHaveProperty("refuse");
		expect("refuse" in choice && choice.refuse).toContain("dokploy-8cpu");
		expect("refuse" in choice && choice.refuse).toContain("it has 4 CPUs");
	});

	it("waits, rather than refusing, when the server that fits is busy", () => {
		expect(
			pickCiTarget({
				candidates: [small, { ...big, running: 2 }],
				maxPerServer: 2,
				maxTotal: 10,
				size: size(8),
			}),
		).toHaveProperty("wait");
	});

	it("holds a repository at its own limit", () => {
		expect(
			repoLimitReason({ repo: "acme/web", running: 2, limit: 2 }),
		).toContain("acme/web already runs 2 jobs");
		expect(
			repoLimitReason({ repo: "acme/web", running: 1, limit: 2 }),
		).toBeNull();
		expect(
			repoLimitReason({ repo: "acme/web", running: 9, limit: null }),
		).toBeNull();
	});
});

describe("warm runners", () => {
	it("tops up to the wanted count within free job slots", () => {
		expect(
			warmPoolDelta({ wanted: 2, idle: 0, running: 0, maxPerServer: 4 }),
		).toBe(2);
		expect(
			warmPoolDelta({ wanted: 2, idle: 1, running: 0, maxPerServer: 4 }),
		).toBe(1);
		expect(
			warmPoolDelta({ wanted: 3, idle: 0, running: 3, maxPerServer: 4 }),
		).toBe(1);
		expect(
			warmPoolDelta({ wanted: 2, idle: 1, running: 4, maxPerServer: 4 }),
		).toBe(0);
		expect(
			warmPoolDelta({ wanted: 0, idle: 2, running: 0, maxPerServer: 4 }),
		).toBe(-2);
	});

	it("counts only this organization's untaken, runner-less warm slots as idle", () => {
		const slots = parseCiSlots(
			[
				"w1700000000000001 network 1 org-a",
				"w1700000000000001 docker 1 org-a",
				"w1700000000000002 docker 1 org-a",
				"w1700000000000002 runner  ",
				"w1700000000000003 docker 1 org-b",
				"w1700000000000004 docker 1 org-a",
				"555 docker  ",
			].join("\n"),
		);
		expect(
			idleWarmSlots(slots, "org-a", new Set(["w1700000000000004"])),
		).toEqual(["w1700000000000001"]);
		expect(slots.get("555")?.warm).toBe(false);
	});

	it("starts a warm slot with a Docker daemon but no runner and no repository cache", () => {
		const slot = warmSlotId(1_700_000_000_000, 0.5);
		expect(slot).toBe("w1700000000000500");
		const script = warmSlotScript({
			slot,
			organizationId: "org-a",
			cpus: 2,
			memoryGb: 4,
			dockerImage: "docker:dind",
		});
		expect(script).toContain(`--name dokploy-ci-${slot}-docker`);
		expect(script).toContain("--label com.abhash.ci.warm=1");
		expect(script).toContain("com.abhash.ci.org=org-a");
		expect(script).not.toContain("actions-runner");
		expect(script).not.toContain(":/var/lib/docker");
	});

	it("takes a warm slot without starting another Docker daemon", () => {
		const script = launchRunnerScript({
			jobId: "42",
			repo: "acme/web",
			jitConfig: "abc",
			cpus: 2,
			memoryGb: 4,
			runnerImage: "ghcr.io/actions/actions-runner:latest",
			dockerImage: "docker:dind",
			cacheVolume: cacheVolumeName("acme/web"),
			policy: { imageAgeHours: 72, buildCacheGb: 10, buildCacheAgeHours: 168 },
			warmSlot: "w1700000000000500",
		});
		expect(script).not.toContain("--privileged");
		expect(script).not.toContain("network create");
		expect(script).toContain("--name dokploy-ci-w1700000000000500 ");
		expect(script).toContain("--label com.abhash.ci.for=42");
		expect(script).not.toContain(":/var/lib/docker");
		expect(script).toContain(
			`for t in ${toolCacheVolumes(cacheVolumeName("acme/web")).join(" ")};`,
		);
		expect(script).toContain("-v $tools:/home/runner/_work/_tool");
	});
});

describe("job timeout", () => {
	const now = Date.parse("2026-12-12T12:00:00Z");
	const minutesAgo = (m: number) => new Date(now - m * 60_000).toISOString();

	it("stops a job that ran past its timeout and marks it timed out", () => {
		expect(
			sweepVerdict({
				job: {
					status: "running",
					startedAt: minutesAgo(31),
					launchedAt: minutesAgo(32),
				},
				now,
				timeoutMinutes: 30,
				runnerPresent: true,
			}),
		).toEqual({
			status: "timed_out",
			reason: "Timed out: stopped after 30 minutes",
		});
		expect(
			sweepVerdict({
				job: {
					status: "running",
					startedAt: minutesAgo(29),
					launchedAt: minutesAgo(30),
				},
				now,
				timeoutMinutes: 30,
				runnerPresent: true,
			}),
		).toBeNull();
	});

	it("still catches idle and vanished runners", () => {
		expect(
			sweepVerdict({
				job: { status: "waiting", startedAt: null, launchedAt: minutesAgo(16) },
				now,
				timeoutMinutes: 30,
				runnerPresent: true,
			})?.status,
		).toBe("cancelled");
		expect(
			sweepVerdict({
				job: {
					status: "running",
					startedAt: minutesAgo(5),
					launchedAt: minutesAgo(6),
				},
				now,
				timeoutMinutes: 30,
				runnerPresent: false,
			})?.status,
		).toBe("error");
		expect(
			sweepVerdict({
				job: {
					status: "running",
					startedAt: minutesAgo(5),
					launchedAt: minutesAgo(6),
				},
				now,
				timeoutMinutes: 30,
				runnerPresent: null,
			}),
		).toBeNull();
	});
});

describe("failed job retention", () => {
	it("keeps the workspace in a shell container that exits on its own", () => {
		const script = keepForDebugScript({
			slot: "42",
			repo: "acme/web",
			runnerImage: "ghcr.io/actions/actions-runner:latest",
			cpus: 2,
			memoryGb: 4,
			minutes: 30,
		});
		expect(script).toContain("--name dokploy-ci-42-debug");
		expect(script).toContain("--network dokploy-ci-42");
		expect(script).toContain("-v dokploy-ci-42-work:/home/runner/_work");
		expect(script).toContain("-e DOCKER_HOST=tcp://docker:2375");
		expect(script).toContain("--label com.abhash.ci.role=debug");
		expect(script).toContain("--entrypoint sleep");
		expect(script).toContain(" 1920 ");
		expect(script).not.toContain("--privileged");
		expect(script).not.toContain("docker.sock");
	});

	it("removes the kept shell on teardown", () => {
		expect(teardownScript("42")).toContain("dokploy-ci-42-debug");
		expect(teardownScript("w1700000000000500")).toContain(
			"dokploy-ci-w1700000000000500-docker",
		);
	});

	it("defaults to keeping failed jobs for 30 minutes", () => {
		const settings = ciSettingsSchema.parse({});
		expect(settings.keepFailedMinutes).toBe(30);
		expect(settings.warmRunners).toBe(0);
		expect(settings.actionsCache).toBe(true);
	});
});

describe("live logs", () => {
	it("masks live lines like stored logs", () => {
		const lines = maskLiveLog(
			[
				"√ Connected to GitHub",
				"Running job: build",
				"::dokploy-live-pages::",
				"﻿2026-12-12T12:00:00Z echo hunter2-secret-value",
				"token ghp_abcdefghijklmnopqrstuvwxyz0123456789",
			].join("\n"),
			["hunter2-secret-value"],
		);
		expect(lines[0]).toBe("√ Connected to GitHub");
		expect(lines.join("\n")).not.toContain("hunter2-secret-value");
		expect(lines.join("\n")).not.toContain(
			"ghp_abcdefghijklmnopqrstuvwxyz0123456789",
		);
		expect(lines[2]?.startsWith("2026-12-12")).toBe(true);
		expect(maskLiveLog("", [])).toEqual([]);
	});

	it("reads the runner's output and its unsent step pages", () => {
		const script = liveLogScript("42");
		expect(script).toContain("docker logs --tail 200 dokploy-ci-42");
		expect(script).toContain("_diag/pages");
	});
});

describe("shared Actions cache", () => {
	it("pins the cache server by digest and caps its size", () => {
		expect(ACTIONS_CACHE_IMAGE).toMatch(/@sha256:[a-f0-9]{64}$/);
		const script = ensureActionsCacheScript(10);
		expect(script).toContain(`-e CACHE_MAX_SIZE_BYTES=${10 * 1024 ** 3}`);
		expect(script).toContain("--restart unless-stopped");
		expect(script).not.toMatch(/ -p |--publish/);
	});

	it("points the runner at the cache server only when it's connected", () => {
		const base = {
			jobId: "42",
			repo: "acme/web",
			jitConfig: "abc",
			cpus: 2,
			memoryGb: 4,
			runnerImage: "ghcr.io/actions/actions-runner:latest",
			dockerImage: "docker:dind",
			cacheVolume: null,
			policy: { imageAgeHours: 72, buildCacheGb: 10, buildCacheAgeHours: 168 },
		};
		const on = launchRunnerScript({ ...base, actionsCache: { maxGb: 10 } });
		expect(on).toContain(
			"docker network connect --alias actions-cache dokploy-ci-42",
		);
		expect(on).toContain(`ACTIONS_RESULTS_URL=${ACTIONS_CACHE_URL}`);
		expect(on).toContain(`ACTIONS_CACHE_URL=${ACTIONS_CACHE_URL}`);
		expect(on).toContain('[ -n "$cache_ok" ]');
		expect(on).toContain("Runner.Worker.dll");
		const off = launchRunnerScript(base);
		expect(off).not.toContain("actions-cache");
		expect(off).not.toContain("Runner.Worker.dll");
	});

	it("detaches the cache server before removing a job's network", () => {
		const down = teardownScript("42").split("\n");
		const detach = down.findIndex((l) => l.includes("network disconnect"));
		const remove = down.findIndex((l) => l.includes("network rm"));
		expect(detach).toBeGreaterThan(-1);
		expect(detach).toBeLessThan(remove);
	});

	it("clears a repository's sticky volumes with its cache", () => {
		const volume = cacheVolumeName("acme/web");
		const script = clearCacheScript(volume);
		expect(script).toContain(`${volume}-tools`);
		expect(script).toContain(`${volume}-home`);
		expect(script).toContain("echo busy");
	});
});
