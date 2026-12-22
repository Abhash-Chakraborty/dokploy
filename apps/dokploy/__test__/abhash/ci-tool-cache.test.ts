import { execFileSync } from "node:child_process";
import {
	cachePruneScript,
	clearCacheScript,
	launchRunnerScript,
	stickyVolumes,
	TOOL_CACHE_POOL,
	toolCacheVolumes,
} from "@dokploy/server/services/abhash/ci/runner";
import { describe, expect, it } from "vitest";

const cacheVolume = "dokploy-ci-cache-acme-erp-1234abcd";
const spec = {
	jobId: "42",
	repo: "acme/erp",
	jitConfig: "abc",
	cpus: 2,
	memoryGb: 4,
	runnerImage: "ghcr.io/actions/actions-runner:latest",
	dockerImage: "docker:dind",
	cacheVolume,
	policy: { imageAgeHours: 72, buildCacheGb: 10, buildCacheAgeHours: 168 },
};

const pickLines = (script: string) =>
	script
		.split("\n")
		.filter((l) => /^(tools=|\[ -n "\$tools" \]|sticky_mounts=)/.test(l))
		.filter((l) => !l.includes("docker run") && !l.includes("volume create"));

/** Runs the pick lines with a fake `docker ps` that reports the given volumes as held. */
const pick = (script: string, held: string[]) =>
	execFileSync(
		"bash",
		[
			"-c",
			[
				"set -e",
				`docker() { for v in ${held.join(" ") || "none"}; do [ "$4" = "volume=$v" ] && echo busy; done; return 0; }`,
				...pickLines(script),
				'echo "$tools|$sticky_mounts"',
			].join("\n"),
		],
		{ encoding: "utf8" },
	).trim();

describe("tool cache pool", () => {
	const pool = toolCacheVolumes(cacheVolume);
	const script = launchRunnerScript(spec);

	it("keeps the first copy's old name and adds numbered ones", () => {
		expect(pool).toHaveLength(TOOL_CACHE_POOL);
		expect(pool[0]).toBe(stickyVolumes(cacheVolume).tools);
		expect(pool[1]).toBe(`${cacheVolume}-tools-2`);
	});

	it("takes the first copy no running job holds", () => {
		expect(pick(script, [])).toBe(
			`${pool[0]}|-v ${cacheVolume}-home:/home/runner/.cache -v ${pool[0]}:/home/runner/_work/_tool`,
		);
		expect(pick(script, [pool[0] as string]).split("|")[0]).toBe(pool[1]);
	});

	it("unpacks into the job's own workspace when every copy is taken", () => {
		expect(pick(script, pool)).toBe(
			`|-v ${cacheVolume}-home:/home/runner/.cache`,
		);
	});

	it("gives the job's Docker daemon the same cache paths as the runner", () => {
		const lines = script.split("\n");
		const picked = lines.findIndex((l) => l.startsWith("sticky_mounts="));
		const daemon = lines.findIndex((l) => l.includes("--privileged"));
		const runner = lines.findIndex((l) => l.includes("--env-file"));
		expect(picked).toBeGreaterThan(-1);
		expect(picked).toBeLessThan(daemon);
		expect(lines[daemon]).toContain("$sticky_mounts");
		expect(lines[runner]).toContain("$sticky_mounts");
	});

	it("still picks a copy for a warm slot, whose daemon already runs", () => {
		const warm = launchRunnerScript({ ...spec, warmSlot: "w1700000000000500" });
		expect(warm).not.toContain("--privileged");
		expect(pick(warm, []).split("|")[0]).toBe(pool[0]);
	});

	it("makes the runner's home not group-writable, as on GitHub's runners", () => {
		const runner = script.split("\n").find((l) => l.includes("--env-file"));
		expect(runner).toContain("chmod go-w /home/runner");
		expect(runner).toMatch(
			/chmod go-w \/home\/runner[^;]*\|\| true;.*\.\/run\.sh --jitconfig/,
		);
	});

	it("clears and prunes every copy", () => {
		const clear = clearCacheScript(cacheVolume);
		for (const v of pool) expect(clear).toContain(`'${v}'`);
		const prune = cachePruneScript({
			policy: spec.policy,
			helperImage: "alpine:3.20",
		});
		expect(prune).toContain(`while [ $i -le ${TOOL_CACHE_POOL} ]`);
		expect(prune).toContain('parts="$parts $v-tools-$i"');
	});
});
