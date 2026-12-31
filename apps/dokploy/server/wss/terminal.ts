import type http from "node:http";
import {
	execAsync,
	findServerById,
	getWebServerSettings,
	IS_CLOUD,
	validateRequest,
} from "@dokploy/server";
import { IS_DEMO } from "@dokploy/server/constants";
import {
	getLocalSsh,
	hostOperatingSystem,
	localSshCandidates,
	saveLocalSsh,
} from "@dokploy/server/services/abhash/local-terminal";
import { keyCheckedTarget } from "@dokploy/server/services/abhash/ssh/pool";
import { Client, type ClientCallback, type ConnectConfig } from "ssh2";
import { WebSocketServer } from "ws";
import { DEMO_TERMINAL_MESSAGE } from "@/lib/demo";
import { getDockerHost } from "../utils/docker";
import { canAccessTerminalOverWss, devopsShellDenial } from "./authorize";
import { openHostShellThroughDocker } from "./host-shell";

import {
	hasPlanOverWss,
	isSignInBlockedOverWss,
	needsTwoFactorOverWss,
} from "./plan";
import {
	auditWssConnection,
	parseTerminalResizeMessage,
	setupLocalServerSSHKey,
} from "./utils";

// Many teams log in as a user with passwordless sudo (a "deploy" user) rather
// than root. sudo -n never prompts, so a missing sudo rule falls back to the
// user's own shell with one line saying why, instead of hanging on a password.
const ROOT_SHELL = `if sudo -n true 2>/dev/null; then exec sudo -n -i; else printf '\\033[33m%s\\033[0m\\r\\n' "Passwordless sudo isn't set up for $(id -un), so this is your own shell."; exec "\${SHELL:-/bin/sh}" -l; fi`;

export const getLocalServerIp = async () => {
	try {
		const command = `ip addr show | grep -E "inet (192.168.|10.|172.1[6-9].|172.2[0-9].|172.3[0-1].)" | head -n1 | awk '{print $2}' | cut -d/ -f1`;
		const { stdout } = await execAsync(command);
		const ip = stdout.trim();
		return (
			ip ||
			"We were unable to obtain the local server IP, please use your private IP address"
		);
	} catch (error) {
		console.error("Error to obtain local server IP", error);
		return "We were unable to obtain the local server IP, please use your private IP address";
	}
};

/**
 * ssh2 frequently surfaces failures with an empty `message`, which left the
 * terminal printing just "SSH connection error: ❌". Build a line that names
 * the failure and says what to do about it.
 */
const describeSshError = (err: Error & { code?: string; level?: string }) => {
	const code = err.code ?? "";
	const detail = err.message?.trim();

	const known: Record<string, string> = {
		ECONNREFUSED:
			"the server refused the connection — check that sshd is running and the port is correct",
		ETIMEDOUT:
			"the connection timed out — check the host address, firewall rules and security groups",
		"client-timeout":
			"no SSH greeting arrived in time — a firewall is probably dropping the connection",
		EHOSTUNREACH:
			"the host is unreachable from the panel — check networking and firewall rules",
		ENETUNREACH: "the network is unreachable from the panel",
		ENOTFOUND: "the hostname could not be resolved — check the server address",
		ECONNRESET: "the server closed the connection unexpectedly",
	};

	const reason =
		known[code] ??
		(err.level ? known[err.level] : undefined) ??
		detail ??
		(err.level
			? `the SSH client reported "${err.level}"`
			: "no further detail was reported");

	return `SSH connection failed: ${reason}${code ? ` (${code})` : ""}`;
};

/** Resolves to null when the login works, otherwise to the ssh2 error. */
const tryLogIn = (config: ConnectConfig) =>
	new Promise<(Error & { code?: string; level?: string }) | null>((resolve) => {
		const probe = new Client();
		probe
			.once("ready", () => {
				probe.end();
				resolve(null);
			})
			.on("error", (error) => resolve(error))
			.connect({ ...config, readyTimeout: 8_000 });
	});

export const setupTerminalWebSocketServer = (
	server: http.Server<typeof http.IncomingMessage, typeof http.ServerResponse>,
) => {
	const wssTerm = new WebSocketServer({
		noServer: true,
		path: "/terminal",
	});

	server.on("upgrade", (req, socket, head) => {
		const { pathname } = new URL(req.url || "", `http://${req.headers.host}`);
		if (pathname === "/_next/webpack-hmr") {
			return;
		}
		if (pathname === "/terminal") {
			wssTerm.handleUpgrade(req, socket, head, function done(ws) {
				wssTerm.emit("connection", ws, req);
			});
		}
	});

	wssTerm.on("connection", async (ws, req) => {
		if (IS_DEMO) {
			ws.send(`${DEMO_TERMINAL_MESSAGE}\r\n`);
			ws.close(4003, DEMO_TERMINAL_MESSAGE);
			return;
		}
		try {
			const url = new URL(req.url || "", `http://${req.headers.host}`);
			// Status lines are written before any PTY exists, so xterm gets no
			// carriage return from a remote line discipline; bare \n staircases.
			const say = (text: string) => ws.send(text.replace(/\r?\n/g, "\r\n"));
			const serverId = url.searchParams.get("serverId");
			const cols = Math.min(
				500,
				Math.max(20, Number.parseInt(url.searchParams.get("cols") || "80", 10)),
			);
			const rows = Math.min(
				300,
				Math.max(5, Number.parseInt(url.searchParams.get("rows") || "24", 10)),
			);
			const asRoot = url.searchParams.get("asRoot") === "1";
			const { user, session } = await validateRequest(req);
			auditWssConnection(ws, req, { user, session });
			if (!(await hasPlanOverWss(user, session))) {
				ws.close(4003, "Subscribe to a plan to use Dokploy");
				return;
			}
			if (await needsTwoFactorOverWss(user, session)) {
				ws.close(4003, "Set up two-factor authentication first");
				return;
			}
			if (isSignInBlockedOverWss(session)) {
				ws.close(4003, "This organization requires a stronger sign-in method");
				return;
			}
			if (!user || !session || !serverId) {
				ws.close(1008, "Authentication or server selection is missing");
				return;
			}

			if (!(await canAccessTerminalOverWss(user, session, serverId))) {
				ws.close(4003, "Not authorized");
				return;
			}
			const devopsDenial = await devopsShellDenial(user, session, req);
			if (devopsDenial) {
				say(`${devopsDenial}\n`);
				ws.close(4003, "DevOps access needed");
				return;
			}

			let connectionDetails: ConnectConfig = {};

			const isLocalServer = serverId === "local";

			if (isLocalServer) {
				if (IS_CLOUD) {
					say("This feature is not available in the cloud version.");
					ws.close();
					return;
				}
				try {
					say("Setting up private SSH key...\n");
					const privateKey = await setupLocalServerSSHKey();

					if (!privateKey) {
						ws.close();
						return;
					}

					const saved = await getLocalSsh();
					const port = saved?.port ?? 22;
					let dockerHost = saved?.host;
					if (dockerHost) {
						say(`Using host ${dockerHost}:${port} from Host SSH settings\n`);
					} else {
						const webServerSettings = await getWebServerSettings();
						dockerHost = await getDockerHost(port, [
							webServerSettings?.serverIp || "",
						]).catch((error: Error) => {
							throw new Error(
								`${error.message}. If SSH listens elsewhere on this host (another address or port, for example a VPN-only listener), set it under Host SSH settings above the terminal.`,
							);
						});
						say(`Found Docker host: ${dockerHost}\n`);
					}

					let username = saved?.username;
					if (!username) {
						const candidates = localSshCandidates(await hostOperatingSystem());
						say(
							`Looking for a host user that accepts Dokploy's key (${candidates.join(", ")})...\n`,
						);
						for (const candidate of candidates) {
							const failure = await tryLogIn({
								host: dockerHost,
								port,
								username: candidate,
								privateKey,
							});
							if (!failure) {
								username = candidate;
								break;
							}
							// Only a refused key is worth trying the next user for; a
							// network failure would fail the same way for every user.
							if (failure.level !== "client-authentication") {
								say(
									`${describeSshError(failure)}\nOpening a root shell on the host through Docker instead.\n\n`,
								);
								await openHostShellThroughDocker(ws, cols, rows);
								return;
							}
						}
						if (!username) {
							say(
								"No host user accepts Dokploy's SSH key, so this is a root shell on the host through Docker. To use SSH instead, add the key with the command under Host SSH settings.\n\n",
							);
							await openHostShellThroughDocker(ws, cols, rows);
							return;
						}
						await saveLocalSsh({ host: saved?.host, port, username }, user.id);
						say(`Logging in as ${username}; saved for every browser.\n`);
					}

					connectionDetails = {
						host: dockerHost,
						port,
						username,
						privateKey,
					};
				} catch (error) {
					console.error(`Could not prepare the host terminal: ${error}`);
					say(`Could not prepare the host terminal: ${error}\n`);

					say("Opening a root shell on the host through Docker instead.\n\n");
					await openHostShellThroughDocker(ws, cols, rows);
					return;
				}
			} else {
				const server = await findServerById(serverId);

				if (!server) {
					ws.close(1008, "Server not found");
					return;
				}

				if (server.organizationId !== session.activeOrganizationId) {
					ws.close(1008, "Server does not belong to this organization");
					return;
				}

				const { port, username, sshKey, sshKeyId } = server;

				if (!sshKeyId || !sshKey?.privateKey) {
					ws.close(1008, "No SSH private key is configured for this server");
					return;
				}

				// The registered address as before, with the pinned host key checked.
				const target = await keyCheckedTarget(server, server.ipAddress);
				connectionDetails = {
					...target,
					port,
					username,
					privateKey: sshKey.privateKey,
				};
			}
			connectionDetails.readyTimeout = 15_000;
			connectionDetails.keepaliveInterval = 10_000;
			connectionDetails.keepaliveCountMax = 3;

			// The client may have left while the host login was being prepared.
			if (ws.readyState !== ws.OPEN) return;

			const conn = new Client();
			let fellBack = false;
			ws.once("close", () => conn.destroy());
			let _stdout = "";
			let _stderr = "";

			say("Connecting...\n");

			conn
				.once("ready", () => {
					// Clear terminal content once connected
					ws.send("\x1bc");

					const pty = { term: "xterm-256color", cols, rows };
					const open = (callback: ClientCallback) =>
						asRoot && connectionDetails.username !== "root"
							? conn.exec(ROOT_SHELL, { pty }, callback)
							: conn.shell(pty, callback);
					open((err, stream) => {
						if (err) {
							say(`Unable to start shell: ${err.message}\n`);
							ws.close(1011, "Unable to start remote shell");
							conn.end();
							return;
						}
						// The browser may have left while the shell was opening.
						if (ws.readyState !== ws.OPEN) {
							stream.close();
							conn.end();
							return;
						}
						ws.once("close", () => stream.close());

						stream
							.on("close", (code: number, _signal: string) => {
								say(`\nContainer closed with code: ${code}\n`);
								conn.end();
								ws.close();
							})
							.on("data", (data: string) => {
								_stdout += data.toString();
								ws.send(data.toString());
							})
							.stderr.on("data", (data) => {
								_stderr += data.toString();
								ws.send(data.toString());
								console.error("Error: ", data.toString());
							});

						ws.on("message", (message) => {
							try {
								let command: string | Buffer[] | Buffer | ArrayBuffer;
								if (Buffer.isBuffer(message)) {
									command = message.toString("utf8");
								} else {
									command = message;
								}
								const text = command.toString();
								const dimensions = parseTerminalResizeMessage(text);
								if (dimensions) {
									stream.setWindow(dimensions.rows, dimensions.cols, 0, 0);
									return;
								}
								stream.write(text);
							} catch (error) {
								// @ts-expect-error
								const errorMessage = error?.message as unknown as string;
								ws.send(errorMessage);
							}
						});
					});
				})
				.on("error", (err) => {
					if (fellBack) return;
					if (isLocalServer && ws.readyState === 1) {
						fellBack = true;
						conn.end();
						say(
							`${describeSshError(err)}\nOpening a root shell on the host through Docker instead.\n\n`,
						);
						void openHostShellThroughDocker(ws, cols, rows);
						return;
					}
					if (err.level === "client-authentication") {
						say(
							`Authentication failed: Unauthorized private SSH key or username.\n❌  Error: ${err.message} ${err.level}`,
						);
					} else {
						say(`
${describeSshError(err)}
`);
					}
					conn.end();
					if (ws.readyState === 1) {
						ws.close(1011, "SSH connection failed");
					}
				})
				.connect(connectionDetails);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			console.error("Terminal connection failed:", error);
			if (ws.readyState === 1) {
				ws.send(`Terminal connection failed: ${message}\r\n`);
				ws.close(1011, "Terminal connection failed");
			}
		}
	});
};
