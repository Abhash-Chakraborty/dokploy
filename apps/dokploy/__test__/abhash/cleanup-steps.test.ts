import { execFileSync } from "node:child_process";
import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	DEFAULT_PROTECT,
	dockerStepScripts,
	globMatches,
	isValidProtectPattern,
	parseStepsPreview,
	protectReason,
	resolveCleanupSteps,
	STEPS_PREVIEW_SCRIPT,
	stoppedContainersScript,
} from "@dokploy/server/services/abhash/cleanup/steps";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const PLATFORM = {
	imageAgeHours: 72,
	buildCacheAgeHours: 168,
	buildCacheGb: 10,
};

describe("cleanup steps", () => {
	it("defaults to what the old safe-maintenance schedule did", () => {
		const steps = resolveCleanupSteps(null, PLATFORM);
		expect(steps).toEqual({
			containers: false,
			images: "dangling",
			imageAgeHours: 72,
			buildCache: true,
			buildCacheAgeHours: 168,
			buildCacheGb: 10,
			volumes: false,
			protect: DEFAULT_PROTECT,
		});
	});

	it("keeps a saved server's own limits and drops unsafe patterns", () => {
		const steps = resolveCleanupSteps(
			{
				buildCacheGb: 20,
				images: "bogus" as never,
				protect: ["rollback-keep-*", "a;rm -rf /", "$(x)", "onlyoffice"],
			},
			PLATFORM,
		);
		expect(steps.buildCacheGb).toBe(20);
		expect(steps.images).toBe("dangling");
		expect(steps.protect).toEqual(["rollback-keep-*", "onlyoffice"]);
	});

	it("accepts only patterns a container name can have", () => {
		for (const ok of ["rollback-keep-*", "*-prev-*", "aips_db.1", "web?"])
			expect(isValidProtectPattern(ok)).toBe(true);
		for (const bad of ["", "a b", "a|b", "a)", "`x`", "x$y", "-x", "a/b"])
			expect(isValidProtectPattern(bad)).toBe(false);
	});

	it("matches names the way the shell's case does", () => {
		expect(globMatches("rollback-keep-*", "rollback-keep-web-2026")).toBe(true);
		expect(globMatches("*-prev-*", "aips-api-prev-3")).toBe(true);
		expect(globMatches("*-prev-*", "previous")).toBe(false);
		expect(globMatches("web?", "web1")).toBe(true);
		expect(globMatches("a.b", "axb")).toBe(false);
	});

	it("says why a container stays", () => {
		expect(protectReason({ name: "x", keepLabel: "true" }, [])).toBe(
			"label dokploy.keep=true",
		);
		expect(protectReason({ name: "dokploy-traefik" }, [])).toBe("Traefik");
		expect(protectReason({ name: "aips-db-prev-1" }, DEFAULT_PROTECT)).toBe(
			"matches *-prev-*",
		);
		expect(protectReason({ name: "old-job" }, DEFAULT_PROTECT)).toBeNull();
	});

	it("runs only the enabled steps, containers before images", () => {
		const off = resolveCleanupSteps(
			{ images: "off", buildCache: false },
			PLATFORM,
		);
		expect(dockerStepScripts(off)).toEqual([]);
		const all = resolveCleanupSteps(
			{ containers: true, images: "unused", volumes: true },
			PLATFORM,
		);
		expect(dockerStepScripts(all).map((entry) => entry.step)).toEqual([
			"containers",
			"images",
			"buildCache",
			"volumes",
		]);
		const scripts = dockerStepScripts(all)
			.map((entry) => entry.script)
			.join("\n");
		expect(scripts).not.toContain("container prune");
		expect(scripts).not.toContain("system prune");
		expect(scripts).not.toContain("volume prune --all");
	});
});

describe("the container step on a fake docker", () => {
	let binDir: string;
	beforeEach(() => {
		binDir = mkdtempSync(path.join(tmpdir(), "fake-docker-"));
	});
	afterEach(() => rmSync(binDir, { recursive: true, force: true }));

	// `docker ps` answers with these "id|name|keep label" rows; everything else is logged.
	const runScript = (
		script: string,
		rows: string[],
		volumes: string[] = [],
	) => {
		const log = path.join(binDir, "calls.log");
		writeFileSync(log, "");
		writeFileSync(path.join(binDir, "ps.txt"), rows.join("\n"));
		writeFileSync(path.join(binDir, "volumes.txt"), volumes.join("\n"));
		writeFileSync(
			path.join(binDir, "docker"),
			`#!/bin/sh
if [ "$1" = ps ]; then cat "${binDir}/ps.txt"; echo; exit 0; fi
if [ "$1" = volume ] && [ "$2" = ls ]; then cat "${binDir}/volumes.txt"; echo; exit 0; fi
echo "$*" >> "${log}"
`,
		);
		chmodSync(path.join(binDir, "docker"), 0o755);
		const stdout = execFileSync("sh", ["-c", script], {
			env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
		}).toString();
		return {
			stdout,
			calls: readFileSync(log, "utf8").trim().split("\n").filter(Boolean),
		};
	};

	const rows = [
		"c1|old-build-job|",
		"c2|rollback-keep-web|",
		"c3|aips-api-prev-2|",
		"c4|onlyoffice|true",
		"c5|dokploy-traefik|",
		"c6|dokploy-traefik-previous|",
		"c7|finished-migration|",
	];

	it("removes only unprotected stopped containers, one by one", () => {
		const { calls, stdout } = runScript(
			stoppedContainersScript(DEFAULT_PROTECT),
			rows,
		);
		expect(calls).toEqual(["rm c1", "rm c7"]);
		expect(stdout).toContain("Stopped containers: 2 removed, 5 protected.");
	});

	it("previews the same split without removing anything", () => {
		const { calls, stdout } = runScript(
			STEPS_PREVIEW_SCRIPT(DEFAULT_PROTECT),
			rows,
			["a".repeat(64), "merkdesk_data", "0123456789abcdef"],
		);
		expect(calls).toEqual([]);
		const preview = parseStepsPreview(stdout);
		expect(preview.containers.remove).toEqual([
			"old-build-job",
			"finished-migration",
		]);
		expect(preview.containers.keep).toEqual([
			"rollback-keep-web",
			"aips-api-prev-2",
			"onlyoffice",
			"dokploy-traefik",
			"dokploy-traefik-previous",
		]);
		// Named volumes never show up as removable.
		expect(preview.volumes).toEqual(["a".repeat(64)]);
	});

	it("honours a server's own patterns", () => {
		const { calls } = runScript(stoppedContainersScript(["old-*"]), rows);
		expect(calls).toEqual(["rm c2", "rm c3", "rm c7"]);
	});
});
