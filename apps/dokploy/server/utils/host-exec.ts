import { spawn } from "node:child_process";
import { findServerById, getWebServerSettings } from "@dokploy/server";
import {
	getLocalSsh,
	hostOperatingSystem,
	localSshCandidates,
	saveLocalSsh,
} from "@dokploy/server/services/abhash/local-terminal";
import { getPlatformDefaults } from "@dokploy/server/services/abhash/platform-defaults";
import { Client, type ConnectConfig } from "ssh2";
import { setupLocalServerSSHKey } from "../wss/utils";
import { getDockerHost } from "./docker";

export type HostResult = { code: number; stdout: string; stderr: string };

// The script is fed on stdin to `sh -s`: on the command line it would show in
// the server's process list, rescue passwords included.
const sshRun = (
	config: ConnectConfig,
	script: string,
	timeoutMs: number,
): Promise<HostResult> =>
	new Promise((resolve, reject) => {
		const conn = new Client();
		const timer = setTimeout(() => {
			conn.end();
			reject(new Error(`No answer from the server after ${timeoutMs / 1000}s`));
		}, timeoutMs);
		conn
			.once("ready", () => {
				conn.exec("sh -s", (error, stream) => {
					if (error) {
						clearTimeout(timer);
						conn.end();
						reject(error);
						return;
					}
					let stdout = "";
					let stderr = "";
					stream
						.on("close", (code?: number | null) => {
							clearTimeout(timer);
							conn.end();
							// No status means the shell died from a signal.
							resolve({
								code: typeof code === "number" ? code : 255,
								stdout,
								stderr,
							});
						})
						.on("data", (data: Buffer) => {
							stdout += data.toString();
						})
						.stderr.on("data", (data: Buffer) => {
							stderr += data.toString();
						});
					stream.end(script);
				});
			})
			.once("error", (error) => {
				clearTimeout(timer);
				reject(error);
			})
			.connect({ readyTimeout: 15_000, ...config });
	});

const canLogIn = (config: ConnectConfig) =>
	new Promise<(Error & { level?: string }) | null>((resolve) => {
		const probe = new Client();
		probe
			.once("ready", () => {
				probe.end();
				resolve(null);
			})
			.once("error", (error) => resolve(error))
			.connect({ ...config, readyTimeout: 8_000 });
	});

/**
 * SSH with the saved Host SSH login, or the first usual user that accepts
 * Dokploy's key (saved for next time, as the host terminal does). Null when
 * no login works: the caller then runs the script through Docker.
 */
const localConfig = async (): Promise<ConnectConfig | null> => {
	const saved = await getLocalSsh();
	const privateKey = await setupLocalServerSSHKey();
	if (!privateKey) throw new Error("Could not read Dokploy's local SSH key");
	const port = saved?.port ?? 22;
	let host = saved?.host;
	if (!host) {
		try {
			host = await getDockerHost(port, [
				(await getWebServerSettings())?.serverIp || "",
			]);
		} catch {
			return null;
		}
	}
	if (saved?.username) {
		return { host, port, username: saved.username, privateKey };
	}
	// Two users at most: each miss is a failed login that fail2ban counts.
	for (const username of localSshCandidates(await hostOperatingSystem())) {
		const config = { host, port, username, privateKey };
		const failure = await canLogIn(config);
		if (!failure) {
			await saveLocalSsh({ host: saved?.host, port, username });
			return config;
		}
		if (failure.level !== "client-authentication") return null;
	}
	return null;
};

/**
 * Runs the script as root on the Dokploy host through a privileged helper
 * container, like the host terminal's fallback. The panel already holds the
 * Docker socket, which is root on the host, so this grants nothing new. The
 * script goes in on stdin so it never shows in a process list.
 */
const dockerRun = async (
	script: string,
	timeoutMs: number,
): Promise<HostResult> => {
	// In development the panel may run on a production host; only a sandbox
	// Docker daemon (DOCKER_HOST, set by the sandbox script) is fair game.
	if (process.env.NODE_ENV !== "production" && !process.env.DOCKER_HOST) {
		throw new Error(
			"Running on the host through Docker is off in development unless DOCKER_HOST points at a sandbox daemon",
		);
	}
	const { helperImage } = await getPlatformDefaults();
	return new Promise((resolve, reject) => {
		const child = spawn(
			"docker",
			[
				"run",
				"--rm",
				"-i",
				"--privileged",
				"--pid=host",
				"--network=host",
				"--label",
				"com.abhash.host-exec=1",
				"-v",
				"/:/host",
				"--entrypoint",
				"chroot",
				helperImage,
				"/host",
				"sh",
				"-c",
				"if command -v nsenter >/dev/null 2>&1; then exec nsenter -t 1 -m -u -i -n -p -- sh -s; else exec sh -s; fi",
			],
			{ env: process.env },
		);
		let stdout = "";
		let stderr = "";
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new Error(`No answer from the host after ${timeoutMs / 1000}s`));
		}, timeoutMs);
		child.stdout.on("data", (data: Buffer) => {
			stdout += data.toString();
		});
		child.stderr.on("data", (data: Buffer) => {
			stderr += data.toString();
		});
		child.once("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.once("close", (code) => {
			clearTimeout(timer);
			resolve({ code: typeof code === "number" ? code : 255, stdout, stderr });
		});
		child.stdin.end(script);
	});
};

const remoteConfig = async (serverId: string): Promise<ConnectConfig> => {
	const server = await findServerById(serverId);
	if (!server.sshKey?.privateKey) {
		throw new Error("No SSH key is configured for this server");
	}
	return {
		host: server.ipAddress,
		port: server.port,
		username: server.username,
		privateKey: server.sshKey.privateKey,
	};
};

/** Runs a script on a server ("local" is the Dokploy host) and never throws on a non-zero exit. */
export const runOnHost = async (
	serverId: string,
	script: string,
	options: { timeoutMs?: number } = {},
): Promise<HostResult> => {
	const timeoutMs = options.timeoutMs ?? 120_000;
	if (serverId !== "local") {
		return sshRun(await remoteConfig(serverId), script, timeoutMs);
	}
	const config = await localConfig();
	return config
		? sshRun(config, script, timeoutMs)
		: dockerRun(script, timeoutMs);
};

/** The first "ERROR ..." line a script printed, for a readable message. */
export const scriptError = (result: HostResult) =>
	result.stderr
		.split("\n")
		.find((line) => line.startsWith("ERROR "))
		?.slice(6) ??
	(result.stderr.trim().split("\n").slice(-1)[0] ||
		`exited with code ${result.code}`);
