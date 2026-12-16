import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[][]);
const listed = vi.hoisted(() => ({ names: [] as string[] }));
const ptys = vi.hoisted(
	() =>
		[] as {
			args: string[];
			kill: ReturnType<typeof vi.fn>;
			exit: (code: number) => void;
		}[],
);

vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	execFile: (
		_cmd: string,
		args: string[],
		_opts: unknown,
		cb: (err: Error | null, out?: { stdout: string; stderr: string }) => void,
	) => {
		calls.push(args);
		const stdout =
			args[0] === "ps"
				? listed.names.join("\n")
				: args[0] === "inspect"
					? "ghcr.io/example/dokploy:v1\n"
					: "";
		cb(null, { stdout, stderr: "" });
	},
}));

vi.mock("node-pty", () => ({
	spawn: (_cmd: string, args: string[]) => {
		let onExit: (e: { exitCode: number }) => void = () => {};
		const pty = {
			args,
			kill: vi.fn(),
			exit: (code: number) => onExit({ exitCode: code }),
		};
		ptys.push(pty);
		return {
			onData: () => {},
			onExit: (cb: typeof onExit) => {
				onExit = cb;
			},
			kill: pty.kill,
			resize: () => {},
			write: () => {},
		};
	},
}));

class FakeSocket extends EventEmitter {
	OPEN = 1;
	readyState = 1;
	sent: string[] = [];
	send(data: string) {
		this.sent.push(data);
	}
	close() {
		this.readyState = 3;
		this.emit("close");
	}
}

const { openHostShellThroughDocker, sweepHostShells, MAX_SESSION_MS } =
	await import("@/server/wss/host-shell");

const removals = () =>
	calls.filter((args) => args[0] === "rm").map((args) => args.slice(2));

beforeEach(() => {
	vi.stubEnv("NODE_ENV", "production");
	calls.length = 0;
	ptys.length = 0;
	listed.names = [];
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

describe("host shell containers", () => {
	it("starts the container without the image's health check", async () => {
		const ws = new FakeSocket();
		await openHostShellThroughDocker(ws as never, 80, 24);
		expect(ptys[0]?.args).toContain("--no-healthcheck");
		expect(ptys[0]?.args).toContain("com.dokploy.host-shell=true");
		ws.close();
	});

	it("removes the container once even when close and exit both fire", async () => {
		const ws = new FakeSocket();
		await openHostShellThroughDocker(ws as never, 80, 24);
		const name = ptys[0]?.args[ptys[0].args.indexOf("--name") + 1];
		ws.close();
		ptys[0]?.exit(0);
		await Promise.resolve();
		expect(ptys[0]?.kill).toHaveBeenCalledTimes(1);
		expect(removals()).toEqual([[name]]);
	});

	it("sweeps containers left by an earlier panel, keeping live sessions", async () => {
		const ws = new FakeSocket();
		await openHostShellThroughDocker(ws as never, 80, 24);
		const live = ptys[0]?.args[ptys[0].args.indexOf("--name") + 1] as string;
		listed.names = ["dokploy-host-shell-dead0001", live];
		calls.length = 0;
		const removed = await sweepHostShells();
		expect(removed).toEqual(["dokploy-host-shell-dead0001"]);
		expect(removals()).toEqual([["dokploy-host-shell-dead0001"]]);
		ws.close();
	});

	it("leaves the Docker daemon alone in development without a sandbox", async () => {
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("DOCKER_HOST", "");
		listed.names = ["dokploy-host-shell-dead0001"];
		expect(await sweepHostShells()).toEqual([]);
		expect(calls).toEqual([]);
	});

	it("ends a session after the maximum lifetime", async () => {
		vi.useFakeTimers();
		const ws = new FakeSocket();
		await openHostShellThroughDocker(ws as never, 80, 24);
		vi.advanceTimersByTime(MAX_SESSION_MS + 1);
		expect(ws.readyState).toBe(3);
		expect(ptys[0]?.kill).toHaveBeenCalledTimes(1);
		expect(removals()).toHaveLength(1);
	});
});
