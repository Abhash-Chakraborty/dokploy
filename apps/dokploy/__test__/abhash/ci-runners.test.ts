import {
	decideWorkflowJob,
	type WorkflowJobPayload,
} from "@dokploy/server/services/abhash/ci/decide";
import {
	freeSlotFor,
	memoryWait,
	pickCiTarget,
	retryDelayMs,
} from "@dokploy/server/services/abhash/ci/placement";
import {
	cachePruneScript,
	cacheVolumeName,
	ciNames,
	launchRunnerScript,
	parseCiContainers,
	teardownScript,
} from "@dokploy/server/services/abhash/ci/runner";
import {
	blake2b,
	boxKeyPair,
	encryptForGithub,
	openSealedBox,
	sealedBox,
} from "@dokploy/server/services/abhash/ci/sealed-box";
import { missingCiGrants } from "@dokploy/server/services/abhash/github/app-grants";
import { describe, expect, it } from "vitest";

const queued = (labels: string[]): WorkflowJobPayload => ({
	action: "queued",
	workflow_job: { id: 42, run_id: 7, labels, name: "build" },
	repository: { full_name: "acme/web" },
});

const on = { enabled: true };
const noForks = { allowForks: false };

describe("workflow_job decision", () => {
	it("queues a job that asks for a Dokploy runner", () => {
		expect(
			decideWorkflowJob({
				payload: queued(["self-hosted", "dokploy"]),
				settings: on,
				repo: noForks,
				fromFork: false,
			}),
		).toEqual({ kind: "queue" });
		expect(
			decideWorkflowJob({
				payload: queued(["Self-Hosted", "Dokploy", "linux", "x64"]),
				settings: on,
				repo: noForks,
				fromFork: false,
			}).kind,
		).toBe("queue");
	});

	it("takes runs-on: dokploy without self-hosted, which GitHub also gives our runners", () => {
		for (const labels of [["dokploy"], ["Dokploy", "dokploy-4cpu"]]) {
			expect(
				decideWorkflowJob({
					payload: queued(labels),
					settings: on,
					repo: noForks,
					fromFork: false,
				}).kind,
			).toBe("queue");
		}
	});

	it("ignores jobs meant for other runners", () => {
		for (const labels of [
			["ubuntu-latest"],
			["self-hosted"],
			["self-hosted", "coolify"],
		]) {
			expect(
				decideWorkflowJob({
					payload: queued(labels),
					settings: on,
					repo: noForks,
					fromFork: false,
				}).kind,
			).toBe("ignore");
		}
	});

	it("skips a job that wants labels the runner lacks", () => {
		const decision = decideWorkflowJob({
			payload: queued(["self-hosted", "dokploy", "gpu"]),
			settings: on,
			repo: noForks,
			fromFork: false,
		});
		expect(decision).toMatchObject({ kind: "skip" });
		expect(decision.kind === "skip" && decision.reason).toContain("gpu");
	});

	it("records but doesn't run jobs while CI is off", () => {
		expect(
			decideWorkflowJob({
				payload: queued(["self-hosted", "dokploy"]),
				settings: { enabled: false },
				repo: noForks,
				fromFork: false,
			}),
		).toEqual({ kind: "skip", reason: "CI runners are off" });
	});

	it("never runs fork pull requests unless the repository allows them", () => {
		const payload = queued(["self-hosted", "dokploy"]);
		expect(
			decideWorkflowJob({
				payload,
				settings: on,
				repo: noForks,
				fromFork: true,
			}).kind,
		).toBe("skip");
		// Not knowing counts as a fork.
		expect(
			decideWorkflowJob({
				payload,
				settings: on,
				repo: noForks,
				fromFork: null,
			}).kind,
		).toBe("skip");
		expect(
			decideWorkflowJob({
				payload,
				settings: on,
				repo: { allowForks: true },
				fromFork: true,
			}).kind,
		).toBe("queue");
	});

	it("maps progress and conclusions", () => {
		const job = { id: 1, run_id: 2, runner_name: "dokploy-1-1" };
		expect(
			decideWorkflowJob({
				payload: { action: "in_progress", workflow_job: job },
				settings: on,
				repo: noForks,
				fromFork: false,
			}),
		).toEqual({ kind: "started", runnerName: "dokploy-1-1" });
		const finished = (conclusion: string | null) =>
			decideWorkflowJob({
				payload: { action: "completed", workflow_job: { ...job, conclusion } },
				settings: on,
				repo: noForks,
				fromFork: false,
			});
		expect(finished("success")).toMatchObject({ status: "succeeded" });
		expect(finished("failure")).toMatchObject({ status: "failed" });
		expect(finished("cancelled")).toMatchObject({ status: "cancelled" });
		expect(finished("timed_out")).toMatchObject({ status: "failed" });
	});
});

const policy = { imageAgeHours: 72, buildCacheGb: 10, buildCacheAgeHours: 168 };
const spec = {
	jobId: "123456",
	repo: "acme/web",
	jitConfig: "eyJzZWNyZXQiOiJqaXQifQ==",
	cpus: 2,
	memoryGb: 4,
	runnerImage: "ghcr.io/actions/actions-runner:latest",
	dockerImage: "docker:dind",
	cacheVolume: cacheVolumeName("acme/web"),
	policy,
};

describe("runner command", () => {
	const script = launchRunnerScript(spec);
	const runLines = script
		.split("\n")
		.filter((l) => l.startsWith("docker run -d"));

	it("caps CPU and memory (reservation + 1 GB headroom) on both containers, with no swap", () => {
		expect(runLines).toHaveLength(2);
		for (const line of runLines) {
			expect(line).toContain("--cpus 2");
			expect(line).toContain("--memory 5120m --memory-swap 5120m");
			expect(line).toContain("--rm");
			expect(line).toContain("--label com.abhash.ci=1");
			expect(line).toContain("--label com.abhash.ci.job=123456");
		}
	});

	it("never hands the job the host's Docker socket", () => {
		expect(script).not.toMatch(/docker\.sock/);
		expect(script).not.toMatch(/\/var\/run\/docker/);
		const runner = runLines.find((l) => l.includes("actions-runner"));
		expect(runner).toContain("-e DOCKER_HOST=tcp://docker:2375");
		expect(runner).toContain(`--network container:${ciNames("123456").docker}`);
		expect(runner).not.toContain("--privileged");
	});

	it("runs the runner in its daemon's network, so published ports answer on localhost", () => {
		const runner = runLines.find((l) => l.includes("actions-runner")) ?? "";
		expect(runner).toMatch(/--network container:dokploy-ci-123456\S* /);
		expect(runner).not.toContain("--network dokploy-ci-123456 ");
		const noDaemon = launchRunnerScript({ ...spec, dind: false })
			.split("\n")
			.find((l) => l.includes("actions-runner") && l.includes("--name"));
		expect(noDaemon).toContain(`--network ${ciNames("123456").network}`);
		expect(noDaemon).not.toContain("container:");
	});

	it("keeps the JIT config off the runner's command line", () => {
		const runner = runLines.find((l) => l.includes("actions-runner")) ?? "";
		expect(runner).not.toContain(spec.jitConfig);
		expect(runner).toContain("./run.sh --jitconfig");
		expect(script).toContain(`ACTIONS_RUNNER_JITCONFIG=${spec.jitConfig}`);
	});

	it("mounts the repository cache only when given one", () => {
		expect(script).toContain(`-v ${spec.cacheVolume}:/var/lib/docker`);
		const cold = launchRunnerScript({ ...spec, cacheVolume: null });
		expect(cold).not.toContain(":/var/lib/docker");
		expect(cold).not.toContain("builder prune");
	});

	it("starts in another slot when given one, under the same job label", () => {
		const moved = launchRunnerScript({ ...spec, slot: "1234562" });
		expect(moved).toContain("docker network create");
		expect(moved).toContain("dokploy-ci-1234562");
		expect(moved).not.toMatch(/dokploy-ci-123456[^2]/);
		expect(moved).toContain("--label com.abhash.ci.for=123456");
		expect(() =>
			launchRunnerScript({ ...spec, slot: "1; rm -rf /" }),
		).toThrow();
	});

	it("refuses a job id that could inject shell", () => {
		expect(() => ciNames("1; rm -rf /")).toThrow();
	});

	it("tears down everything the job created", () => {
		const down = teardownScript("123456");
		expect(down).toContain(
			"docker rm -f -v dokploy-ci-123456 dokploy-ci-123456-docker",
		);
		expect(down).toContain("docker volume rm dokploy-ci-123456-work");
		expect(down).toContain("docker network rm dokploy-ci-123456");
	});

	// The shared registry mirror and Actions cache join every job network. If
	// one stays connected, `network rm` fails silently and the network leaks.
	it("disconnects whatever is still on the job network before removing it", () => {
		const down = teardownScript("123456");
		expect(down).toContain(
			"docker network inspect -f '{{range .Containers}}{{.Name}} {{end}}' dokploy-ci-123456",
		);
		expect(down).toContain(
			'docker network disconnect -f dokploy-ci-123456 "$c"',
		);
		expect(down.indexOf("network disconnect")).toBeLessThan(
			down.indexOf("docker network rm"),
		);
	});

	// A retried job used to fail forever on "network with name ... already exists".
	it("clears a failed earlier start of the same job before creating its network", () => {
		const cold = launchRunnerScript({ ...spec, cacheVolume: null });
		const clear = cold.indexOf("--filter name=^dokploy-ci-123456$");
		const create = cold.indexOf("docker network create");
		expect(clear).toBeGreaterThan(-1);
		expect(clear).toBeLessThan(create);
		expect(cold.slice(clear, create)).toContain(
			"docker network rm dokploy-ci-123456",
		);
	});

	it("reads which job each CI container belongs to", () => {
		const found = parseCiContainers(
			"12 runner\n12 docker\n\n13 docker\nbad x\n",
		);
		expect([...found.keys()]).toEqual(["12", "13"]);
		expect(found.get("12")?.has("runner")).toBe(true);
		expect(found.get("13")?.has("runner")).toBe(false);
	});
});

describe("CI placement", () => {
	const calm = { diskPercent: 40, memPercent: 40, loadPerCore: 0.2 };
	const busy = { diskPercent: 40, memPercent: 80, loadPerCore: 1.5 };

	it("picks the least busy server with a free slot", () => {
		expect(
			pickCiTarget({
				candidates: [
					{ id: "a", name: "A", pressure: busy, running: 0 },
					{ id: "b", name: "B", pressure: calm, running: 0 },
				],
				maxPerServer: 2,
				maxTotal: 4,
			}),
		).toEqual({ target: "b", name: "B" });
	});

	it("respects the per-server cap", () => {
		expect(
			pickCiTarget({
				candidates: [
					{ id: "a", name: "A", pressure: calm, running: 2 },
					{ id: "b", name: "B", pressure: busy, running: 1 },
				],
				maxPerServer: 2,
				maxTotal: 10,
			}),
		).toEqual({ target: "b", name: "B" });
		expect(
			pickCiTarget({
				candidates: [{ id: "a", name: "A", pressure: calm, running: 2 }],
				maxPerServer: 2,
				maxTotal: 10,
			}),
		).toHaveProperty("wait");
	});

	it("respects the global cap", () => {
		expect(
			pickCiTarget({
				candidates: [
					{ id: "a", name: "A", pressure: calm, running: 1 },
					{ id: "b", name: "B", pressure: calm, running: 1 },
				],
				maxPerServer: 4,
				maxTotal: 2,
			}),
		).toEqual({ wait: "All 2 CI slots are in use" });
	});

	it("waits while every server is at the hold threshold", () => {
		const full = { diskPercent: 96, memPercent: 20, loadPerCore: 0 };
		const choice = pickCiTarget({
			candidates: [{ id: "a", name: "A", pressure: full, running: 0 }],
			maxPerServer: 2,
			maxTotal: 2,
		});
		expect(choice).toHaveProperty("wait");
		expect("wait" in choice && choice.wait).toContain("Disk is 96% full");
		expect(
			pickCiTarget({ candidates: [], maxPerServer: 1, maxTotal: 1 }),
		).toHaveProperty("wait");
	});
});

describe("CI cache", () => {
	it("names one volume per repository, case-insensitively", () => {
		expect(cacheVolumeName("Acme/Web")).toBe(cacheVolumeName("acme/web"));
		expect(cacheVolumeName("a/b-c")).not.toBe(cacheVolumeName("a-b/c"));
		expect(cacheVolumeName("acme/web")).toMatch(
			/^dokploy-ci-cache-[a-z0-9_.-]+$/,
		);
	});

	it("prunes by age and size, and never a cache in use", () => {
		const script = cachePruneScript({ policy, helperImage: "alpine:3.20" });
		expect(script).toContain("--filter label=com.abhash.ci.cache=1");
		expect(script).toContain('docker ps -aq --filter volume="$v"');
		expect(script).toContain(`-gt ${168 * 3600}`);
		expect(script).toContain(`-gt ${10 * 2 * 1024 * 1024}`);
		expect(script).toContain('docker volume rm "$v"');
	});
});

describe("sealed box", () => {
	const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

	it("matches BLAKE2b test vectors", () => {
		expect(hex(blake2b(new Uint8Array(), 24))).toBe(
			"ab3b5331a7135ed50d0f182d026e60abdb3646fd51bcf8a3",
		);
		expect(hex(blake2b(new TextEncoder().encode("abc"), 24))).toBe(
			"56a17e38cc371a46b12c32f18e0c61de2a84e9c2555b114e",
		);
		expect(hex(blake2b(new TextEncoder().encode("abc")))).toBe(
			"ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d17d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923",
		);
		const bytes = (n: number) =>
			Uint8Array.from({ length: n }, (_, i) => i % 256);
		expect(hex(blake2b(bytes(64), 24))).toBe(
			"aa054507b4916837a6d2b35b1ce7c525facdb7868ed55a8a",
		);
		expect(hex(blake2b(bytes(256), 24))).toBe(
			"d69cd6c11a0717c95ffca06a528d6109bc5f9daed3cc34c1",
		);
		expect(
			hex(
				blake2b(
					Uint8Array.from({ length: 300 }, (_, i) => i % 251),
					24,
				),
			),
		).toBe("fdddba3306d69e1243d7b6aac355ba0d0eeea4f7459bca6c");
	});

	it("round-trips a secret sealed for a repository key", () => {
		const repoKey = boxKeyPair();
		const sealed = encryptForGithub(
			"s3cr3t value ✓",
			Buffer.from(repoKey.publicKey).toString("base64"),
		);
		const opened = openSealedBox(
			new Uint8Array(Buffer.from(sealed, "base64")),
			repoKey,
		);
		expect(opened && new TextDecoder().decode(opened)).toBe("s3cr3t value ✓");
		const other = boxKeyPair();
		expect(
			openSealedBox(new Uint8Array(Buffer.from(sealed, "base64")), other),
		).toBeNull();
	});

	it("uses a fresh ephemeral key every time", () => {
		const { publicKey } = boxKeyPair();
		const message = new TextEncoder().encode("same");
		expect(hex(sealedBox(message, publicKey))).not.toBe(
			hex(sealedBox(message, publicKey)),
		);
		expect(sealedBox(message, publicKey)).toHaveLength(32 + 16 + 4);
	});
});

describe("GitHub App grants", () => {
	it("lists what an installation still has to approve", () => {
		expect(
			missingCiGrants({
				permissions: {
					administration: "read",
					actions: "read",
					statuses: "write",
				},
				events: ["push"],
			}),
		).toEqual({
			permissions: ["administration", "actions", "secrets", "workflows"],
			event: true,
		});
		expect(
			missingCiGrants({
				permissions: {
					administration: "write",
					actions: "write",
					secrets: "write",
					statuses: "write",
					workflows: "write",
				},
				events: ["push", "workflow_job"],
			}),
		).toEqual({ permissions: [], event: false });
	});
});

describe("slot for a relaunched job", () => {
	it("keeps the job id when nothing else runs there", () => {
		expect(freeSlotFor("152874885937", 2, new Set(["152874886024"]))).toBe(
			null,
		);
	});

	it("moves aside when another job took this job's runner and still runs in its slot", () => {
		// 15.12: white-label ran in Checks' slot; reusing it failed with
		// "network dokploy-ci-152874885937 already exists".
		const held = new Set(["152874885937", "1528748859372"]);
		const slot = freeSlotFor("152874885937", 2, held);
		expect(slot).toBe("1528748859373");
		expect(held.has(slot as string)).toBe(false);
	});
});

describe("memory a server promises to CI jobs", () => {
	const build = {
		id: "__local__",
		name: "saits-build",
		pressure: null,
		shape: { arch: "x64" as const, cpus: 8, memoryGb: 31 },
	};
	const big = { cpus: 4, memoryGb: 8, arch: null, label: "dokploy-4cpu" };

	it("lets a fourth 8 GB job wait on a 31 GB server (15.12)", () => {
		const choice = pickCiTarget({
			candidates: [{ ...build, running: 3, reservedGb: 24 }],
			maxPerServer: 4,
			maxTotal: 4,
			size: big,
		});
		expect(choice).toEqual({
			wait: "Waiting for memory: jobs running on saits-build may use 24 GB of 27 GB at their peak, this job up to 8 GB",
			backfill: true,
		});
	});

	it("starts it when it fits", () => {
		const choice = pickCiTarget({
			candidates: [{ ...build, running: 2, reservedGb: 16 }],
			maxPerServer: 4,
			maxTotal: 4,
			size: big,
		});
		expect(choice).toEqual({ target: "__local__", name: "saits-build" });
	});

	it("runs a job bigger than the share alone on an empty server", () => {
		expect(memoryWait({ ...build, reservedGb: 0 }, 28)).toBe(null);
	});
});

describe("retryDelayMs", () => {
	it("waits 30 s, then doubles up to 10 minutes", () => {
		expect([1, 2, 3, 4, 5, 6, 7, 20].map(retryDelayMs)).toEqual([
			30_000, 60_000, 120_000, 240_000, 480_000, 600_000, 600_000, 600_000,
		]);
	});

	it("never goes below 30 s", () => {
		expect(retryDelayMs(0)).toBe(30_000);
	});
});
