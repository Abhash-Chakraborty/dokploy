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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { execAsync } = vi.hoisted(() => ({ execAsync: vi.fn() }));

vi.mock("@dokploy/server/utils/process/execAsync", () => ({
	execAsync,
	execAsyncRemote: vi.fn(),
}));

import {
	cleanupAll,
	cleanupContainers,
	cleanupSystem,
} from "@dokploy/server/utils/docker/utils";

let binDir: string;

// Fake `docker` that answers `container inspect` with the given states and logs every other call.
const runWithFakeDocker = (script: string, states: Record<string, string>) => {
	const log = path.join(binDir, "calls.log");
	writeFileSync(log, "");
	const cases = Object.entries(states)
		.map(
			([name, running]) => `[ "$a" = "${name}" ] && echo ${running} && found=1`,
		)
		.join("; ");
	writeFileSync(
		path.join(binDir, "docker"),
		`#!/bin/sh
if [ "$1" = container ] && [ "$2" = inspect ]; then
	shift 4; status=0
	for a in "$@"; do found=; ${cases || ":"}; [ -z "$found" ] && echo "No such container: $a" >&2 && status=1; done
	exit $status
fi
[ "$1" = node ] && exit 0
echo "$*" >> "${log}"
`,
	);
	writeFileSync(path.join(binDir, "ps"), "#!/bin/sh\n");
	chmodSync(path.join(binDir, "docker"), 0o755);
	chmodSync(path.join(binDir, "ps"), 0o755);
	execFileSync("sh", ["-c", script], {
		env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
	});
	return readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
};

const commandOf = async (fn: () => Promise<unknown>) => {
	execAsync.mockClear();
	await fn();
	return execAsync.mock.calls.map(([command]) => command as string);
};

describe("docker cleanup keeps Traefik and deliberate stopped containers", () => {
	beforeEach(() => {
		binDir = mkdtempSync(path.join(tmpdir(), "fake-docker-"));
	});

	afterEach(() => {
		rmSync(binDir, { recursive: true, force: true });
	});

	it("cleanupContainers removes stopped containers one by one and keeps Traefik", async () => {
		const [script] = await commandOf(() => cleanupContainers());
		const calls = runWithFakeDocker(script!, {});
		// The fake answers `docker ps` with nothing, so nothing is removed.
		expect(calls).not.toContain("container prune --force");
		expect(script).toContain("dokploy-traefik|dokploy-traefik-*");
		expect(script).toContain("rollback-keep-*|*-prev-*");
	});

	it("cleanupSystem never prunes containers or the whole system by default", async () => {
		const [script] = await commandOf(() => cleanupSystem());
		const calls = runWithFakeDocker(script!, { "dokploy-traefik": "true" });
		expect(calls).not.toContain("container prune --force");
		expect(calls).not.toContain("system prune --all --force");
		expect(calls.some((call) => call.startsWith("rm "))).toBe(false);
		expect(calls).toContain("image prune --force");
	});

	it("cleanupAll runs the default steps: untagged images and old build cache", async () => {
		const scripts = await commandOf(() => cleanupAll());
		const calls = scripts.flatMap((script) =>
			runWithFakeDocker(script, { "dokploy-traefik": "false" }),
		);
		expect(calls).toContain("image prune --force");
		expect(calls).toContain("builder prune --force --filter until=168h");
		expect(calls).not.toContain("image prune --all --force");
		expect(calls).not.toContain("builder prune --all --force");
		expect(calls).not.toContain("container prune --force");
		expect(calls.some((call) => call.startsWith("volume prune"))).toBe(false);
		expect(calls.some((call) => call.startsWith("rm "))).toBe(false);
	});
});
