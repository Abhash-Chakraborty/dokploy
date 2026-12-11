import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import os from "node:os";
import { promisify } from "node:util";
import { spawn } from "node-pty";
import type { WebSocket } from "ws";
import { parseTerminalResizeMessage } from "./utils";

const run = promisify(execFile);

// util-linux (and so nsenter) ships in the panel's own Debian-based image;
// busybox in alpine has it too, for panels whose container name we can't read.
const FALLBACK_IMAGE = "alpine:3.20";

const panelImage = async () => {
	try {
		const { stdout } = await run(
			"docker",
			["inspect", "--format", "{{.Config.Image}}", os.hostname()],
			{ timeout: 5_000 },
		);
		return stdout.trim() || FALLBACK_IMAGE;
	} catch {
		return FALLBACK_IMAGE;
	}
};

/**
 * A root login shell on the host without SSH. The panel already holds the
 * host's Docker socket, which is root-equivalent, so a privileged container
 * that joins PID 1's namespaces adds no access it didn't have. Callers must
 * have checked that the user may open the host terminal (owner or admin).
 */
export const openHostShellThroughDocker = async (
	ws: WebSocket,
	cols: number,
	rows: number,
) => {
	// In development the panel may run on a production host; only a sandbox
	// Docker daemon (DOCKER_HOST, set by the sandbox script) is fair game.
	if (process.env.NODE_ENV !== "production" && !process.env.DOCKER_HOST) {
		ws.send(
			"The host shell is off in development unless DOCKER_HOST points at a sandbox daemon.\r\n",
		);
		ws.close(1011, "Host shell is off in development");
		return;
	}
	const name = `dokploy-host-shell-${randomBytes(4).toString("hex")}`;
	const image = await panelImage();
	const shell = spawn(
		"docker",
		[
			"run",
			"--rm",
			"-it",
			"--name",
			name,
			"--label",
			"com.dokploy.host-shell=true",
			"--privileged",
			"--pid=host",
			"--net=host",
			"--ipc=host",
			"--uts=host",
			"--entrypoint",
			"nsenter",
			image,
			"-t",
			"1",
			"-m",
			"-u",
			"-i",
			"-n",
			"-p",
			"--",
			"/bin/sh",
			"-c",
			'cd "$HOME" 2>/dev/null || cd /; if command -v bash >/dev/null; then exec bash -l; else exec sh -l; fi',
		],
		{ name: "xterm-256color", cols, rows, env: process.env },
	);

	let closed = false;
	const cleanUp = () => {
		if (closed) return;
		closed = true;
		shell.kill();
		run("docker", ["rm", "-f", name], { timeout: 10_000 }).catch(() => {});
	};

	shell.onData((data) => {
		if (ws.readyState === ws.OPEN) ws.send(data);
	});
	shell.onExit(({ exitCode }) => {
		if (ws.readyState === ws.OPEN) {
			ws.send(`\r\nHost shell closed with code ${exitCode}\r\n`);
			ws.close();
		}
		cleanUp();
	});
	ws.on("close", cleanUp);
	ws.on("message", (message) => {
		const text = Buffer.isBuffer(message)
			? message.toString("utf8")
			: message.toString();
		const size = parseTerminalResizeMessage(text);
		if (size) {
			shell.resize(size.cols, size.rows);
			return;
		}
		shell.write(text);
	});
};
