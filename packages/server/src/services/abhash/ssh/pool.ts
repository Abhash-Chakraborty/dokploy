import { createHash } from "node:crypto";
import { eq, isNull } from "drizzle-orm";
import type { Client } from "ssh2";
import { db } from "../../../db";
import { abhashServerMeta, server } from "../../../db/schema";
import { findServerById } from "../../server";
import { createAuditLog } from "../audit-log";
import { connectCandidates } from "./address";
import {
	connectWithFailover,
	currentCandidate,
	dialSsh,
	type FailoverEvent,
	type HostKeyVerdict,
	NoPathError,
	type PathCandidate,
} from "./paths";

export {
	HostKeyMismatchError,
	HostKeyNotPinnedError,
	NoPathError,
} from "./paths";

const IDLE_MS = 60_000;
const KEEPALIVE_MS = 15_000;
// sshd allows 10 sessions per connection by default; stay well under it and
// retry the rest, since other Dokploy features share these connections.
const MAX_CONCURRENT_PER_SERVER = 6;
const CHANNEL_RETRIES = 4;

type Entry = {
	client: Client;
	inFlight: number;
	idleTimer?: NodeJS.Timeout;
	closing: boolean;
};

const shared = globalThis as unknown as {
	__abhashSshPool?: Map<string, Entry>;
	__abhashSshWaiters?: Map<string, (() => void)[]>;
	__abhashSshConnecting?: Map<string, Promise<Entry>>;
};
shared.__abhashSshPool ??= new Map();
shared.__abhashSshWaiters ??= new Map();
shared.__abhashSshConnecting ??= new Map();
const pool = shared.__abhashSshPool;
const waiters = shared.__abhashSshWaiters;
const connecting = shared.__abhashSshConnecting;

export const fingerprint = (key: Buffer) =>
	`SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;

const meta = (serverId: string) =>
	db.query.abhashServerMeta.findFirst({
		where: eq(abhashServerMeta.serverId, serverId),
	});

/**
 * Trust on first use: the first key seen is remembered and then enforced.
 * The row is created here if nothing has made one yet. Accepting a key
 * without recording it would leave the server unpinned, and every later
 * connection would accept whatever key it was shown.
 */
export const hostKeyVerdict = async (
	serverId: string,
	key: Buffer,
	options: { mayPin: boolean } = { mayPin: true },
): Promise<HostKeyVerdict> => {
	const seen = fingerprint(key);
	const row = await meta(serverId);
	if (!row?.hostKey) {
		// A key is only ever learned over the preferred path, never over a
		// failover one that someone blocking the mesh pushed Dokploy onto.
		if (!options.mayPin) return "unpinned";
		const organizationId =
			row?.organizationId ??
			(
				await db.query.server.findFirst({
					where: eq(server.serverId, serverId),
					columns: { organizationId: true },
				})
			)?.organizationId;
		if (!organizationId) return "mismatch";
		await db
			.insert(abhashServerMeta)
			.values({ serverId, organizationId, hostKey: seen })
			.onConflictDoUpdate({
				target: abhashServerMeta.serverId,
				set: { hostKey: seen, hostKeyMismatch: false, updatedAt: new Date() },
				// Two first connections can race; only one of them pins.
				setWhere: isNull(abhashServerMeta.hostKey),
			});
		return (await meta(serverId))?.hostKey === seen ? "ok" : "mismatch";
	}
	if (row.hostKey === seen) return "ok";
	await db
		.update(abhashServerMeta)
		.set({ hostKeyMismatch: true, updatedAt: new Date() })
		.where(eq(abhashServerMeta.serverId, serverId));
	return "mismatch";
};

export const verifyHostKey = async (
	serverId: string,
	key: Buffer,
	options: { mayPin: boolean } = { mayPin: true },
) => (await hostKeyVerdict(serverId, key, options)) === "ok";

const pathLabel = (path: PathCandidate) =>
	path.network
		? `${path.network} (${path.address})`
		: `the public address ${path.address}`;

/**
 * Notes a change of path on the server's row, for the notice in the UI,
 * and in the audit log.
 */
export const recordPathChange = async (
	server: { serverId: string; name: string; organizationId: string },
	event: FailoverEvent,
	failover: boolean,
) => {
	await db
		.update(abhashServerMeta)
		.set({
			connectPath: failover
				? {
						address: event.to.address,
						network: event.to.network,
						providerId: event.to.providerId,
						preferredAddress: event.from.address,
						preferredNetwork: event.from.network,
						reason: event.reason,
						since: new Date().toISOString(),
					}
				: null,
			updatedAt: new Date(),
		})
		.where(eq(abhashServerMeta.serverId, server.serverId));
	await createAuditLog({
		organizationId: server.organizationId,
		userId: null,
		userEmail: "system",
		userRole: "system",
		action: "update",
		resourceType: "server",
		resourceId: server.serverId,
		resourceName: failover
			? `${server.name}: ${event.from.network ?? event.from.address} isn't reachable, using ${pathLabel(event.to)}`
			: `${server.name}: back on ${pathLabel(event.to)}`,
		metadata: {
			event: failover ? "ssh.failover" : "ssh.recovered",
			from: event.from.address,
			fromNetwork: event.from.network,
			to: event.to.address,
			toNetwork: event.to.network,
			reason: event.reason,
		},
	});
};

const connect = async (serverId: string) => {
	const server = await findServerById(serverId);
	if (!server.sshKeyId) throw new Error("No SSH key available for this server");
	const candidates = await connectCandidates(server);
	let pathChanged = false;
	const { result, candidate } = await connectWithFailover(
		serverId,
		candidates,
		(candidate, options) =>
			dialSsh(
				serverId,
				candidate.address,
				{
					port: server.port,
					username: server.username,
					privateKey: server.sshKey?.privateKey,
					keepaliveInterval: KEEPALIVE_MS,
				},
				{
					timeoutMs: options.timeoutMs,
					verify: (key) =>
						hostKeyVerdict(serverId, key, { mayPin: options.mayPin }),
				},
			),
		{
			onFailover: (event) => {
				pathChanged = true;
				return recordPathChange(server, event, true);
			},
			onRecover: (event) => {
				pathChanged = true;
				return recordPathChange(server, event, false);
			},
		},
	);
	if (!pathChanged && candidate.address === candidates[0]?.address) {
		// After a restart the in-memory state is gone, but the row may still
		// say the server is on a failover path. Clear it once.
		await clearStalePath(server, candidate).catch((error) =>
			console.error("[ssh] clearing the failover notice:", error),
		);
	}
	return result;
};

const clearStalePath = async (
	server: { serverId: string; name: string; organizationId: string },
	preferred: PathCandidate,
) => {
	const meta = await db.query.abhashServerMeta.findFirst({
		where: eq(abhashServerMeta.serverId, server.serverId),
		columns: { connectPath: true },
	});
	const stale = meta?.connectPath;
	if (!stale) return;
	await recordPathChange(
		server,
		{
			serverId: server.serverId,
			from: {
				address: stale.address,
				network: stale.network,
				providerId: stale.providerId,
				kind: null,
			},
			to: preferred,
			reason: "back on the preferred path",
		},
		false,
	);
};

type HostVerifier = (key: Buffer, callback?: (ok: boolean) => void) => void;

type DirectTarget = {
	host: string;
	hostVerifier?: HostVerifier;
};

/**
 * An ssh2 `hostVerifier` that checks the key against the one pinned for the
 * server, exactly as the pool does: a mismatch is refused and flagged, and
 * only the preferred path may pin a key the first time. ssh2 calls it with
 * the raw key and a callback for an asynchronous answer.
 */
export const pinnedHostVerifier =
	(serverId: string, options: { mayPin: boolean }): HostVerifier =>
	(key, callback) => {
		void hostKeyVerdict(serverId, key, options).then(
			(verdict) => callback?.(verdict === "ok"),
			() => callback?.(false),
		);
	};

/**
 * The address to use for a client that opens its own connections (Docker
 * over SSH), chosen like connectAddress, with the pool's host key check.
 */
export const pinnedSshTarget = async (server: {
	serverId: string;
	ipAddress: string;
	organizationId?: string | null;
}) => {
	const candidates = await connectCandidates(server);
	const candidate = currentCandidate(server.serverId, candidates);
	if (!candidate) throw new NoPathError(server.serverId);
	return {
		host: candidate.address,
		hostVerifier: pinnedHostVerifier(server.serverId, {
			mayPin: candidate.address === candidates[0]?.address,
		}),
	};
};

/**
 * A host key check for a client that keeps the address it has always used
 * (log and terminal streams, and the command fallback when the pool is
 * off). A key that differs from the pinned one is refused and flagged. A
 * key is only pinned when the address is the preferred path; anywhere else
 * a server with nothing pinned yet connects as it did before.
 */
export const keyCheckedTarget = async (
	server: {
		serverId: string;
		ipAddress: string;
		organizationId?: string | null;
	},
	address: string,
): Promise<DirectTarget> => {
	const preferred = await connectCandidates(server).then(
		(candidates) => candidates[0]?.address,
		() => undefined,
	);
	const mayPin = address === preferred;
	return {
		host: address,
		hostVerifier: (key, callback) => {
			void hostKeyVerdict(server.serverId, key, { mayPin }).then(
				(verdict) => callback?.(verdict !== "mismatch"),
				() => callback?.(false),
			);
		},
	};
};

/**
 * Where a one-off SSH client (setup, validation, audits, file drops, log
 * streams, sandboxes) connects, and the host key check to use there.
 *
 * The plain case, one address that is the registered one, stays exactly as
 * before. Any other address gets the same host key check as the pool, and
 * with several networks the pool first finds the working path, so these
 * clients fail over (and are refused) the same way.
 */
export const directSshTarget = async (server: {
	serverId: string;
	ipAddress: string;
	organizationId?: string | null;
}): Promise<DirectTarget> => {
	const candidates = await connectCandidates(server);
	const [preferred] = candidates;
	if (!preferred) throw new NoPathError(server.serverId);
	if (candidates.length === 1 && preferred.address === server.ipAddress) {
		return { host: server.ipAddress };
	}
	if (candidates.length > 1) {
		// Opens (or reuses) the pooled connection: failover, key check, audit.
		const probe = await execPooled(server.serverId, "true", {
			timeoutMs: 30_000,
		});
		if (probe.exitCode !== 0) {
			throw new Error("The server didn't answer a test command over SSH");
		}
	}
	const target =
		currentCandidate(server.serverId, candidates)?.address ?? preferred.address;
	return {
		host: target,
		hostVerifier: pinnedHostVerifier(server.serverId, {
			mayPin: target === preferred.address,
		}),
	};
};

/**
 * Whether Dokploy can log in at one address and run a command there, on a
 * connection of its own that leaves the pool alone. The host key has to
 * match the pinned one; a probe never pins a key.
 */
export const probeAddress = async (
	serverId: string,
	address: string,
	timeoutMs = 8_000,
): Promise<{ ok: true } | { ok: false; reason: string }> => {
	try {
		const server = await findServerById(serverId);
		if (!server.sshKeyId)
			throw new Error("No SSH key available for this server");
		const client = await dialSsh(
			serverId,
			address,
			{
				port: server.port,
				username: server.username,
				privateKey: server.sshKey?.privateKey,
			},
			{
				timeoutMs,
				verify: (key) => hostKeyVerdict(serverId, key, { mayPin: false }),
			},
		);
		try {
			const code = await new Promise<number>((resolve, reject) => {
				const timer = setTimeout(
					() => reject(new Error("No answer to a test command")),
					timeoutMs,
				);
				client.exec("true", (error, stream) => {
					if (error) {
						clearTimeout(timer);
						reject(error);
						return;
					}
					stream.on("close", (exit: number | null) => {
						clearTimeout(timer);
						resolve(exit ?? 0);
					});
					stream.resume();
					stream.stderr.resume();
				});
			});
			return code === 0
				? { ok: true }
				: { ok: false, reason: `a test command exited with ${code}` };
		} finally {
			client.end();
		}
	} catch (error) {
		return {
			ok: false,
			reason: error instanceof Error ? error.message : String(error),
		};
	}
};

const release = (serverId: string, entry: Entry) => {
	entry.inFlight--;
	const queue = waiters.get(serverId);
	const next = queue?.shift();
	if (next) {
		next();
		return;
	}
	if (entry.inFlight === 0) {
		entry.idleTimer = setTimeout(() => {
			if (entry.inFlight === 0 && !entry.closing) {
				entry.closing = true;
				pool.delete(serverId);
				entry.client.end();
			}
		}, IDLE_MS);
		entry.idleTimer.unref();
	}
};

const openEntry = async (serverId: string) => {
	const client = await connect(serverId);
	const entry: Entry = { client, inFlight: 0, closing: false };
	client.on("close", () => {
		entry.closing = true;
		if (pool.get(serverId) === entry) pool.delete(serverId);
	});
	pool.set(serverId, entry);
	return entry;
};

const acquire = async (serverId: string): Promise<Entry> => {
	let entry = pool.get(serverId);
	if (entry?.closing) entry = undefined;
	if (!entry) {
		// A burst of calls for the same server must share one handshake,
		// or sshd refuses the extra connections.
		let pending = connecting.get(serverId);
		if (!pending) {
			pending = openEntry(serverId).finally(() => connecting.delete(serverId));
			connecting.set(serverId, pending);
		}
		entry = await pending;
	}
	if (entry.idleTimer) clearTimeout(entry.idleTimer);
	if (entry.inFlight >= MAX_CONCURRENT_PER_SERVER) {
		await new Promise<void>((resolve) => {
			const queue = waiters.get(serverId) ?? [];
			queue.push(resolve);
			waiters.set(serverId, queue);
		});
	}
	entry.inFlight++;
	return entry;
};

export type ExecResult = { stdout: string; stderr: string; exitCode: number };

export interface PooledExecOptions {
	timeoutMs?: number;
	signal?: AbortSignal;
	onData?: (chunk: string, stream: "stdout" | "stderr") => void;
	/** Written to the command's stdin, which is then closed. */
	input?: string;
}

/**
 * Runs one command over a pooled connection. Unlike the upstream helper this
 * reuses connections, verifies the host key, applies a timeout and can be
 * cancelled, and it returns the exit code instead of throwing on failure.
 */
const isChannelBusy = (error: unknown) =>
	error instanceof Error && /channel open failure/i.test(error.message);

export const execPooled = async (
	serverId: string,
	command: string,
	options: PooledExecOptions = {},
): Promise<ExecResult> => {
	for (let attempt = 0; ; attempt++) {
		try {
			return await execOnce(serverId, command, options);
		} catch (error) {
			if (!isChannelBusy(error) || attempt >= CHANNEL_RETRIES) throw error;
			await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
		}
	}
};

const execOnce = async (
	serverId: string,
	command: string,
	options: PooledExecOptions,
): Promise<ExecResult> => {
	const entry = await acquire(serverId);
	try {
		return await new Promise<ExecResult>((resolve, reject) => {
			let stdout = "";
			let stderr = "";
			let settled = false;
			const finish = (fn: () => void) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				options.signal?.removeEventListener("abort", onAbort);
				fn();
			};
			const timer = setTimeout(
				() =>
					finish(() =>
						reject(
							new Error(
								`Timed out after ${(options.timeoutMs ?? 120_000) / 1000}s: ${command.slice(0, 80)}`,
							),
						),
					),
				options.timeoutMs ?? 120_000,
			);
			timer.unref();
			const onAbort = () => finish(() => reject(new Error("Cancelled")));
			options.signal?.addEventListener("abort", onAbort, { once: true });

			entry.client.exec(command, (error, stream) => {
				if (error) {
					finish(() => reject(error));
					return;
				}
				stream
					.on("close", (code: number) =>
						finish(() => resolve({ stdout, stderr, exitCode: code ?? 0 })),
					)
					.on("data", (chunk: Buffer) => {
						stdout += chunk.toString();
						options.onData?.(chunk.toString(), "stdout");
					})
					.stderr.on("data", (chunk: Buffer) => {
						stderr += chunk.toString();
						options.onData?.(chunk.toString(), "stderr");
					});
				if (options.input !== undefined) stream.end(options.input);
			});
		});
	} finally {
		release(serverId, entry);
	}
};

export const closeConnection = (serverId: string) => {
	const entry = pool.get(serverId);
	if (!entry) return;
	entry.closing = true;
	pool.delete(serverId);
	entry.client.end();
};

export const closeAllConnections = () => {
	for (const serverId of [...pool.keys()]) closeConnection(serverId);
};

export const poolSize = () => pool.size;
