import type http from "node:http";
import {
	execAsync,
	findServerById,
	getWebServerSettings,
	IS_CLOUD,
	validateRequest,
} from "@dokploy/server";
import {
	getLocalSsh,
	hostOperatingSystem,
	localSshCandidates,
	saveLocalSsh,
} from "@dokploy/server/services/abhash/local-terminal";
import { Client, type ConnectConfig } from "ssh2";
import { WebSocketServer } from "ws";
import { getDockerHost } from "../utils/docker";
import { canAccessTerminalOverWss } from "./authorize";
import { hasPlanOverWss } from "./plan";
import {
	auditWssConnection,
	parseTerminalResizeMessage,
	setupLocalServerSSHKey,
} from "./utils";

const COMMAND_TO_ALLOW_LOCAL_ACCESS = `
# ----------------------------------------
mkdir -p $HOME/.ssh && \\
chmod 700 $HOME/.ssh && \\
touch $HOME/.ssh/authorized_keys && \\
chmod 600 $HOME/.ssh/authorized_keys && \\
(grep -qxF "$(cat /etc/dokploy/ssh/auto_generated-dokploy-local.pub)" $HOME/.ssh/authorized_keys || \\
cat /etc/dokploy/ssh/auto_generated-dokploy-local.pub >> $HOME/.ssh/authorized_keys) && \\
echo "✓ Dokploy SSH key added successfully. Reopen the terminal in Dokploy to reconnect."
# ----------------------------------------`;

const COMMAND_TO_GRANT_PERMISSION_ACCESS = `
# ----------------------------------------
sudo chown -R $USER:$USER /etc/dokploy/ssh
# ----------------------------------------
`;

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
			.once("error", (error) => resolve(error))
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
		try {
			const url = new URL(req.url || "", `http://${req.headers.host}`);
			const serverId = url.searchParams.get("serverId");
			const cols = Math.min(
				500,
				Math.max(20, Number.parseInt(url.searchParams.get("cols") || "80", 10)),
			);
			const rows = Math.min(
				300,
				Math.max(5, Number.parseInt(url.searchParams.get("rows") || "24", 10)),
			);
			const { user, session } = await validateRequest(req);
			auditWssConnection(ws, req, { user, session });
			if (!(await hasPlanOverWss(user, session))) {
				ws.close(4003, "Subscribe to a plan to use Dokploy");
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

			let connectionDetails: ConnectConfig = {};

			const isLocalServer = serverId === "local";

			if (isLocalServer) {
				if (IS_CLOUD) {
					ws.send("This feature is not available in the cloud version.");
					ws.close();
					return;
				}
				try {
					ws.send("Setting up private SSH key...\n");
					const privateKey = await setupLocalServerSSHKey();

					if (!privateKey) {
						ws.close();
						return;
					}

					const saved = await getLocalSsh();
					const port = saved?.port ?? 22;
					let dockerHost = saved?.host;
					if (dockerHost) {
						ws.send(
							`Using host ${dockerHost}:${port} from Host SSH settings\n`,
						);
					} else {
						const webServerSettings = await getWebServerSettings();
						dockerHost = await getDockerHost(port, [
							webServerSettings?.serverIp || "",
						]).catch((error: Error) => {
							throw new Error(
								`${error.message}. If SSH listens elsewhere on this host (another address or port, for example a VPN-only listener), set it under Host SSH settings above the terminal.`,
							);
						});
						ws.send(`Found Docker host: ${dockerHost}\n`);
					}

					let username = saved?.username;
					if (!username) {
						const candidates = localSshCandidates(await hostOperatingSystem());
						ws.send(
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
								ws.send(
									`${describeSshError(failure)}\nCheck the host address and port under Host SSH settings above the terminal.\n`,
								);
								ws.close();
								return;
							}
						}
						if (!username) {
							ws.send(
								`No host user accepts Dokploy's key yet. Run this on the server as the user Dokploy should log in as, then set that user under Host SSH settings:${COMMAND_TO_ALLOW_LOCAL_ACCESS}\n`,
							);
							ws.close();
							return;
						}
						await saveLocalSsh({ host: saved?.host, port, username }, user.id);
						ws.send(`Logging in as ${username}; saved for every browser.\n`);
					}

					connectionDetails = {
						host: dockerHost,
						port,
						username,
						privateKey,
					};
				} catch (error) {
					console.error(`Could not prepare the host terminal: ${error}`);
					ws.send(`Could not prepare the host terminal: ${error}\n`);

					if (
						error instanceof Error &&
						error.message.includes("Permission denied")
					) {
						ws.send(
							`Please run the following command on your server to grant permission access and then reopen this window to reconnect:${COMMAND_TO_GRANT_PERMISSION_ACCESS}`,
						);
					}

					ws.close();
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

				const { ipAddress: host, port, username, sshKey, sshKeyId } = server;

				if (!sshKeyId || !sshKey?.privateKey) {
					ws.close(1008, "No SSH private key is configured for this server");
					return;
				}

				connectionDetails = {
					host,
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
			ws.once("close", () => conn.destroy());
			let _stdout = "";
			let _stderr = "";

			ws.send("Connecting...\n");

			conn
				.once("ready", () => {
					// Clear terminal content once connected
					ws.send("\x1bc");

					conn.shell({ term: "xterm-256color", cols, rows }, (err, stream) => {
						if (err) {
							ws.send(`Unable to start shell: ${err.message}\n`);
							ws.close(1011, "Unable to start remote shell");
							conn.end();
							return;
						}

						stream
							.on("close", (code: number, _signal: string) => {
								ws.send(`\nContainer closed with code: ${code}\n`);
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
					if (err.level === "client-authentication") {
						if (isLocalServer) {
							ws.send(
								`Authentication failed: Please run the command below on your server to allow access. Make sure to run it as the same user as the one set under Host SSH settings:${COMMAND_TO_ALLOW_LOCAL_ACCESS}\nAfter running the command, reopen this window to reconnect. This procedure is required only once.`,
							);
						} else {
							ws.send(
								`Authentication failed: Unauthorized private SSH key or username.\n❌  Error: ${err.message} ${err.level}`,
							);
						}
					} else {
						ws.send(`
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
				ws.send(`Terminal connection failed: ${message}\n`);
				ws.close(1011, "Terminal connection failed");
			}
		}
	});
};
