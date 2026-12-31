import type { EventEmitter } from "node:events";
import { Client } from "ssh2";
import {
	directSshTarget,
	pinnedSshTarget,
} from "../../services/abhash/ssh/pool";

// ~2 min without replies before a silent host is treated as dead.
export const sshKeepalive = { keepaliveInterval: 15_000, keepaliveCountMax: 8 };

const IDLE_MS = 60_000;
// OpenSSH allows 10 sessions per connection by default (MaxSessions).
const MAX_CHANNELS = 8;

interface Server {
	serverId: string;
	ipAddress: string;
	organizationId?: string | null;
	port: number;
	username: string;
	sshKey: { privateKey: string } | null;
}

interface Connection {
	serverId: string;
	key: string;
	client: Client;
	ready: Promise<void>;
	channels: number;
	idleTimer?: NodeJS.Timeout;
}

// esbuild and Next.js each bundle their own copy of this module.
const globalForSsh = globalThis as unknown as { sshPool?: Set<Connection> };
globalForSsh.sshPool ??= new Set();
const pool = globalForSsh.sshPool;

// The mesh address or the working failover path, always with the pinned host key.
const resolveTarget = async (server: Server) => {
	await directSshTarget(server);
	return pinnedSshTarget(server);
};

const getConfig = (server: Server) => ({
	port: server.port,
	username: server.username,
	privateKey: server.sshKey?.privateKey,
	...sshKeepalive,
});

const connect = (server: Server, key: string) => {
	const client = new Client();
	const target = resolveTarget(server);
	const connection: Connection = {
		serverId: server.serverId,
		key,
		client,
		channels: 0,
		ready: new Promise((resolve, reject) => {
			client
				.once("ready", resolve)
				.on("error", (error) => {
					pool.delete(connection);
					client.end();
					reject(error);
				})
				.on("close", () => {
					pool.delete(connection);
					// Settles a caller still waiting; does nothing once connected.
					reject(new Error("SSH connection closed before it was ready"));
				});
			target
				.then(({ host, hostVerifier }) =>
					client.connect({ host, hostVerifier, ...getConfig(server) }),
				)
				.catch(reject);
		}),
	};
	pool.add(connection);
	// connect() throws on an unreadable key without emitting "error".
	connection.ready.catch(() => pool.delete(connection));
	return connection;
};

const release = (connection: Connection) => {
	connection.channels--;
	if (connection.channels > 0) return;
	if (!pool.has(connection)) {
		connection.client.end();
		return;
	}
	connection.idleTimer = setTimeout(() => {
		pool.delete(connection);
		connection.client.end();
	}, IDLE_MS);
};

/** Opens a channel on a shared connection, which is released when the channel closes. */
export const openSshChannel = async <T extends EventEmitter>(
	server: Server,
	open: (
		client: Client,
		callback: (error: Error | undefined, channel: T) => void,
	) => void,
): Promise<{ client: Client; channel: T }> => {
	const key = JSON.stringify([server.ipAddress, getConfig(server)]);
	const existing = [...pool].find(
		(c) =>
			c.serverId === server.serverId &&
			c.key === key &&
			c.channels < MAX_CHANNELS,
	);
	const connection = existing ?? connect(server, key);
	clearTimeout(connection.idleTimer);
	connection.channels++;

	try {
		await connection.ready;
		const channel = await new Promise<T>((resolve, reject) => {
			open(connection.client, (error, channel) =>
				error ? reject(error) : resolve(channel),
			);
		});
		channel.once("close", () => release(connection));
		return { client: connection.client, channel };
	} catch (error) {
		// Only these two errors guarantee the command never started: the server
		// refused the channel (low MaxSessions) or the socket was already closed.
		const neverStarted =
			error instanceof Error &&
			("reason" in error || error.message === "Not connected");
		if (neverStarted) pool.delete(connection);
		release(connection);
		if (existing && neverStarted) return openSshChannel(server, open);
		throw error;
	}
};

/** Stops reusing a server's connections; running commands are left to finish. */
export const retireSshConnections = (serverId: string) => {
	for (const connection of pool) {
		if (connection.serverId !== serverId) continue;
		pool.delete(connection);
		clearTimeout(connection.idleTimer);
		if (connection.channels === 0) connection.client.end();
	}
};
