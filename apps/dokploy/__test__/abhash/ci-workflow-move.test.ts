import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pickRuntime } from "@dokploy/server/services/abhash/ci/isolation";
import {
	macLaunchScript,
	macPrepareScript,
	macSweepScript,
	macTeardownScript,
} from "@dokploy/server/services/abhash/ci/mac-runner";
import { pickCiTarget } from "@dokploy/server/services/abhash/ci/placement";
import {
	launchRunnerScript,
	teardownScript,
} from "@dokploy/server/services/abhash/ci/runner";
import {
	parseCiSize,
	parseServerShape,
	SHAPE_PROBE,
	sizeMismatch,
} from "@dokploy/server/services/abhash/ci/sizes";
import {
	classifyWorkflow,
	hostedLabelTarget,
	rewriteRunsOn,
	summarizePlacements,
} from "@dokploy/server/services/abhash/ci/workflow-move";
import {
	appSettingsLinks,
	missingCiGrants,
	missingMoveGrants,
} from "@dokploy/server/services/abhash/github/app-grants";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const WORKFLOW = `name: CI
on: [push]

jobs:
  test:
    name: Unit tests
    runs-on: ubuntu-latest # fast enough
    steps:
      - uses: actions/checkout@v4
  arm:
    runs-on:
      - ubuntu-24.04-arm
    steps: []
  big:
    runs-on: "ubuntu-latest-8-cores"
    steps: []
  mac:
    runs-on: macos-14
    steps: []
  win:
    runs-on: windows-latest
    steps: []
  android:
    runs-on: ubuntu-22.04
    steps:
      - uses: reactivecircus/android-emulator-runner@v2
  matrix:
    strategy:
      matrix:
        os: [ubuntu-latest, windows-latest]
    runs-on: \${{ matrix.os }}
    steps: []
  mine:
    runs-on: [self-hosted, linux]
    steps: []
  done:
    runs-on: [self-hosted, dokploy]
    steps: []
  reuse:
    uses: ./.github/workflows/deploy.yml
  group:
    runs-on:
      group: large
    steps: []
`;

const none = { android: false, macos: false };
const all = { android: true, macos: true };

const byId = (caps = none) =>
	Object.fromEntries(
		classifyWorkflow(".github/workflows/ci.yml", WORKFLOW, caps).map((j) => [
			j.jobId,
			j,
		]),
	);

describe("workflow finder", () => {
	it("maps GitHub-hosted labels to Dokploy labels", () => {
		expect(hostedLabelTarget("ubuntu-latest")).toEqual({
			platform: "linux",
			extra: [],
		});
		expect(hostedLabelTarget("ubuntu-24.04-arm")?.extra).toEqual([
			"dokploy-arm",
		]);
		expect(hostedLabelTarget("ubuntu-22.04-4-cores")?.extra).toEqual([
			"dokploy-4cpu",
		]);
		expect(hostedLabelTarget("ubuntu-latest-slim")).toBeNull();
		expect(hostedLabelTarget("macos-14")?.platform).toBe("macos");
		expect(hostedLabelTarget("windows-2022")?.platform).toBe("windows");
		expect(hostedLabelTarget("my-runner")).toBeNull();
	});

	it("classifies every job and says why", () => {
		const jobs = byId();
		expect(jobs.test).toMatchObject({
			name: "Unit tests",
			line: 5,
			where: "github",
			movable: true,
			target: ["self-hosted", "dokploy"],
		});
		expect(jobs.arm?.target).toEqual(["self-hosted", "dokploy", "dokploy-arm"]);
		expect(jobs.big?.target).toEqual([
			"self-hosted",
			"dokploy",
			"dokploy-8cpu",
		]);
		expect(jobs.mac).toMatchObject({ platform: "macos", movable: false });
		expect(jobs.mac?.reason).toContain("add a Mac");
		expect(jobs.win).toMatchObject({ platform: "windows", movable: false });
		expect(jobs.android).toMatchObject({ platform: "android", movable: false });
		expect(jobs.android?.reason).toContain("/dev/kvm");
		expect(jobs.matrix).toMatchObject({
			runsOn: "matrix: ubuntu-latest, windows-latest",
			movable: false,
		});
		expect(jobs.mine).toMatchObject({ where: "self-hosted", movable: false });
		expect(jobs.done).toMatchObject({ where: "dokploy", movable: false });
		expect(jobs.reuse).toMatchObject({ movable: false });
		expect(jobs.reuse?.runsOn).toContain("calls");
		expect(jobs.group).toMatchObject({ movable: false });
	});

	it("moves Android and macOS jobs once there is somewhere to run them", () => {
		const jobs = byId(all);
		expect(jobs.android?.target).toEqual([
			"self-hosted",
			"dokploy",
			"dokploy-android",
		]);
		expect(jobs.mac?.target).toEqual([
			"self-hosted",
			"dokploy",
			"dokploy-macos",
		]);
		expect(jobs.win?.movable).toBe(false);
	});

	it("counts jobs for the repository row", () => {
		const summary = summarizePlacements(
			classifyWorkflow("ci.yml", WORKFLOW, none),
		);
		expect(summary.jobs).toBe(11);
		expect(summary.movable).toBe(3);
		expect(summary.onDokploy).toBe(1);
	});

	it("returns nothing for a file that isn't valid YAML", () => {
		expect(classifyWorkflow("x.yml", "jobs: [", none)).toEqual([]);
	});
});

describe("runs-on rewrite", () => {
	it("changes only the runs-on values it was asked to", () => {
		const out = rewriteRunsOn(WORKFLOW, [
			{ jobId: "test", labels: ["self-hosted", "dokploy"] },
			{ jobId: "arm", labels: ["self-hosted", "dokploy", "dokploy-arm"] },
			{ jobId: "big", labels: ["self-hosted", "dokploy", "dokploy-8cpu"] },
		]);
		const before = WORKFLOW.split("\n");
		const after = out.split("\n");
		expect(after).toContain(
			"    runs-on: [self-hosted, dokploy] # fast enough",
		);
		expect(after).toContain("    runs-on: [self-hosted, dokploy, dokploy-arm]");
		expect(after).toContain(
			"    runs-on: [self-hosted, dokploy, dokploy-8cpu]",
		);
		const changed = before.filter((line) => !after.includes(line));
		expect(changed).toEqual([
			"    runs-on: ubuntu-latest # fast enough",
			"      - ubuntu-24.04-arm",
			'    runs-on: "ubuntu-latest-8-cores"',
		]);
		const parsed = parse(out);
		expect(parsed.jobs.arm["runs-on"]).toEqual([
			"self-hosted",
			"dokploy",
			"dokploy-arm",
		]);
		expect(parsed.jobs.arm.steps).toEqual([]);
		expect(parsed.jobs.win["runs-on"]).toBe("windows-latest");
	});

	it("keeps CRLF line endings and the rest of the file byte for byte", () => {
		const crlf = WORKFLOW.replace(/\n/g, "\r\n");
		const out = rewriteRunsOn(crlf, [
			{ jobId: "arm", labels: ["self-hosted", "dokploy"] },
		]);
		expect(out.replace(/\r\n/g, "\n").includes("\n\n\n")).toBe(false);
		expect(out.split("\r\n").length).toBe(crlf.split("\r\n").length - 1);
		expect(out.startsWith(crlf.slice(0, crlf.indexOf("  arm:")))).toBe(true);
		expect(out.endsWith(crlf.slice(crlf.indexOf("    steps: []\r\n  big:"))));
	});

	it("refuses a job without runs-on", () => {
		expect(() =>
			rewriteRunsOn(WORKFLOW, [{ jobId: "reuse", labels: ["dokploy"] }]),
		).toThrow(/no runs-on/);
	});
});

describe("GitHub App permissions", () => {
	it("asks for Workflows with the CI grants", () => {
		expect(
			missingCiGrants({
				permissions: {
					administration: "write",
					actions: "write",
					secrets: "write",
					statuses: "write",
				},
				events: ["workflow_job"],
			}).permissions,
		).toEqual(["workflows"]);
		expect(
			missingMoveGrants({
				permissions: { contents: "write", pull_requests: "read" },
			}),
		).toEqual(["workflows", "pull_requests"]);
	});

	it("links to the app's permission page and the installation", () => {
		expect(
			appSettingsLinks({
				githubUrl: "https://github.com",
				appUrl: "https://github.com/apps/dokploy-2026",
				appOwner: { login: "acme", type: "Organization" },
				installation: { login: "acme", type: "Organization", id: "42" },
			}),
		).toEqual({
			permissions:
				"https://github.com/organizations/acme/settings/apps/dokploy-2026/permissions",
			installation:
				"https://github.com/organizations/acme/settings/installations/42",
		});
		expect(
			appSettingsLinks({
				githubUrl: "https://ghe.example.com/",
				appUrl: "https://ghe.example.com/apps/ci",
				appOwner: { login: "sam", type: "User" },
				installation: { login: "sam", type: "User", id: "7" },
			}),
		).toEqual({
			permissions: "https://ghe.example.com/settings/apps/ci/permissions",
			installation: "https://ghe.example.com/settings/installations/7",
		});
		expect(
			appSettingsLinks({
				githubUrl: null,
				appUrl: null,
				appOwner: null,
				installation: null,
			}),
		).toEqual({ permissions: null, installation: null });
	});
});

const shellCheck = (script: string) => {
	const dir = mkdtempSync(join(tmpdir(), "ci-sh-"));
	try {
		const file = join(dir, "s.sh");
		writeFileSync(file, script);
		execFileSync("sh", ["-n", file]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

// Runs a Mac script's wrapper with `sh` stubbed to syntax-check the script
// it hands over, so the quoted inner script is checked too.
const wrappedCheck = (script: string) => {
	const dir = mkdtempSync(join(tmpdir(), "ci-sh-"));
	try {
		const file = join(dir, "s.sh");
		writeFileSync(file, script);
		execFileSync("sh", [
			"-c",
			'sh() { command sh -n -c "$2"; }; id() { echo 1000; }; . "$0"',
			file,
		]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

describe("more platforms", () => {
	it("reads macOS, KVM and runtimes from the probe", () => {
		expect(
			parseServerShape(
				"x86_64\n8\n16000000\nLinux\nkvm\nio.containerd.runc.v2,runc,runsc,\n",
			),
		).toMatchObject({
			arch: "x64",
			os: "linux",
			kvm: true,
			runtimes: ["io.containerd.runc.v2", "runc", "runsc"],
		});
		expect(
			parseServerShape("arm64\n10\n16777216\nDarwin\nnokvm\n-\n"),
		).toMatchObject({ arch: "arm64", os: "darwin", kvm: false, runtimes: [] });
		shellCheck(SHAPE_PROBE);
	});

	it("parses Android and macOS labels", () => {
		expect(
			parseCiSize(["self-hosted", "dokploy", "dokploy-android"], {
				cpus: 2,
				memoryGb: 4,
			}),
		).toMatchObject({ platform: "android", arch: "x64" });
		expect(
			parseCiSize(
				["self-hosted", "dokploy", "dokploy-android", "dokploy-arm"],
				{
					cpus: 2,
					memoryGb: 4,
				},
			),
		).toHaveProperty("error");
		expect(
			parseCiSize(["self-hosted", "dokploy", "macos"], {
				cpus: 2,
				memoryGb: 4,
			}),
		).toMatchObject({ platform: "macos", labels: ["macos"] });
	});

	it("places Android only on KVM servers and keeps Macs for macOS", () => {
		const linux = {
			arch: "x64" as const,
			cpus: 8,
			memoryGb: 16,
			os: "linux" as const,
		};
		const mac = {
			arch: "arm64" as const,
			cpus: 8,
			memoryGb: 16,
			os: "darwin" as const,
		};
		const android = {
			cpus: 2,
			memoryGb: 4,
			arch: "x64" as const,
			platform: "android" as const,
		};
		expect(sizeMismatch(android, { ...linux, kvm: false })).toBe(
			"it has no /dev/kvm",
		);
		expect(sizeMismatch(android, { ...linux, kvm: true })).toBeNull();
		expect(sizeMismatch({ cpus: 2, memoryGb: 4, arch: null }, mac)).toContain(
			"Mac",
		);
		expect(
			sizeMismatch(
				{ cpus: 2, memoryGb: 4, arch: null, platform: "macos" },
				mac,
			),
		).toBeNull();
		const choice = pickCiTarget({
			candidates: [
				{ id: "a", name: "plain", pressure: null, running: 0, shape: linux },
			],
			maxPerServer: 2,
			maxTotal: 4,
			size: { ...android, label: null },
		});
		expect(choice).toEqual({
			refuse: expect.stringContaining("Android emulator jobs"),
		});
	});

	it("passes /dev/kvm to the runner", () => {
		const script = launchRunnerScript({
			jobId: "123",
			repo: "acme/app",
			jitConfig: "abc",
			cpus: 2,
			memoryGb: 4,
			runnerImage: "ghcr.io/actions/actions-runner:latest",
			dockerImage: "docker:dind",
			cacheVolume: null,
			policy: {
				buildCacheGb: 10,
				buildCacheAgeHours: 72,
			} as Parameters<typeof launchRunnerScript>[0]["policy"],
			kvm: true,
		});
		expect(script).toContain(
			'--device /dev/kvm --group-add "$(stat -c %g /dev/kvm)"',
		);
		shellCheck(script);
	});

	it("installs and runs the GitHub runner natively on a Mac", () => {
		const prepare = macPrepareScript();
		expect(prepare).toContain("actions-runner-osx-$arch-$v.tar.gz");
		expect(prepare).toContain('[ "$(uname -s)" = Darwin ]');
		const launch = macLaunchScript({ jobId: "99", jitConfig: "s3cr'et" });
		expect(launch).toContain("df -k");
		expect(launch).toContain(
			'cp -Rc "$root/runner" "$HOME/.dokploy-ci/jobs/99"',
		);
		expect(launch).toContain("./run.sh --jitconfig");
		expect(launch).toContain("s3cr");
		expect(launch).toContain('sudo -n -H -u "$SUDO_USER" sh -c');
		expect(launch).toContain('rm -rf "$HOME/.dokploy-ci/jobs/99"');
		expect(() => macLaunchScript({ jobId: "9; rm", jitConfig: "x" })).toThrow();
		const teardown = macTeardownScript("99");
		expect(teardown).toContain("pkill -f");
		expect(teardown).toContain("/.dokploy-ci/jobs/99/");
		expect(teardownScript("99")).toContain(teardown);
		expect(teardownScript("w123")).not.toContain(".dokploy-ci");
		for (const script of [prepare, launch, teardown, macSweepScript()]) {
			shellCheck(script);
			wrappedCheck(script);
		}
		expect(() => wrappedCheck(`sh -c 'if then'`)).toThrow();
	});
});

describe("runner isolation", () => {
	const shape = { runtimes: ["runc", "runsc", "kata-qemu"] };

	it("uses the runtime when the server has it", () => {
		expect(pickRuntime("docker", shape, "a")).toEqual({
			runtime: null,
			dind: true,
			note: null,
		});
		expect(pickRuntime("gvisor", shape, "a")).toMatchObject({
			runtime: "runsc",
			dind: false,
		});
		expect(pickRuntime("kata", shape, "a")).toMatchObject({
			runtime: "kata-qemu",
			dind: true,
			note: null,
		});
	});

	it("falls back to Docker with a reason", () => {
		expect(pickRuntime("gvisor", { runtimes: ["runc"] }, "build-1")).toEqual({
			runtime: null,
			dind: true,
			note: "gVisor isn't installed on build-1, so this job runs with plain Docker",
		});
		expect(pickRuntime("kata", null, "b").note).toContain("Couldn't see");
	});

	it("runs a gVisor job without its own Docker daemon", () => {
		const script = launchRunnerScript({
			jobId: "5",
			repo: "acme/app",
			jitConfig: "abc",
			cpus: 2,
			memoryGb: 4,
			runnerImage: "ghcr.io/actions/actions-runner:latest",
			dockerImage: "docker:dind",
			cacheVolume: "dokploy-ci-cache-acme-app-1",
			policy: {
				buildCacheGb: 10,
				buildCacheAgeHours: 72,
			} as Parameters<typeof launchRunnerScript>[0]["policy"],
			warmSlot: "w1",
			runtime: "runsc",
			dind: false,
		});
		expect(script).toContain("--runtime='runsc'");
		expect(script).not.toContain("--privileged");
		expect(script).not.toContain("DOCKER_HOST");
		expect(script).not.toContain(":/var/lib/docker");
		expect(script).toContain("docker network create");
		expect(script).toContain("--memory 5120m --memory-swap 5120m");
		shellCheck(script);
	});
});
