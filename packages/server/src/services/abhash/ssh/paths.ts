import { Client, type ConnectConfig } from "ssh2";
import type { MeshKind } from "../../../db/schema";
import { cidrContains } from "../firewall/cidr";

/** One address Dokploy can reach a server at, and the network it belongs to. */
export type PathCandidate = {
	address: string;
	/** The network's name, or null for the public address. */
	network: string | null;
	providerId: string | null;
	kind: MeshKind | null;
};

export type CandidateMembership = {
	providerId: string;
	name: string;
	kind: MeshKind;
	meshIp: string | null;
	preferred: boolean;
	active: boolean;
	/** The network's range, used to tell whether the public address is in it. */
	range?: string | null;
};

export type CandidateInput = {
	ipAddress: string;
	connectVia: "public" | "mesh";
	/** The organization's "more than one secure network" switch. */
	multiNetwork: boolean;
	/** Whether failing over to a public address is allowed. */
	publicFallback: boolean;
	memberships: CandidateMembership[];
};

const sortMemberships = (rows: CandidateMembership[]) =>
	[...rows].sort(
		(a, b) =>
			Number(b.active) - Number(a.active) ||
			Number(b.preferred) - Number(a.preferred) ||
			a.name.localeCompare(b.name),
	);

/**
 * The server's registered address, labelled with the active network it
 * falls in. A server registered by its Tailscale address is still reached
 * over Tailscale, whatever the connect setting says.
 */
const registeredPath = (
	ipAddress: string,
	memberships: CandidateMembership[],
): PathCandidate => {
	const network = memberships.find(
		(row) =>
			row.active &&
			(row.meshIp === ipAddress ||
				(!!row.range && cidrContains(row.range, ipAddress))),
	);
	return {
		address: ipAddress,
		network: network?.name ?? null,
		providerId: network?.providerId ?? null,
		kind: network?.kind ?? null,
	};
};

const meshPath = (row: CandidateMembership): PathCandidate => ({
	address: row.meshIp as string,
	network: row.name,
	providerId: row.providerId,
	kind: row.kind,
});

/**
 * The addresses to try, in order. With one network (or the switch off) this
 * is exactly one address, the one Dokploy always used: the mesh address when
 * the server connects over the mesh, otherwise the registered address.
 *
 * With several networks: the preferred network first, then the other active
 * networks. The registered address comes last, and only when it is itself on
 * a secure network or the organization allows public fallback, so blocking
 * the mesh can't push Dokploy onto the internet.
 */
export const orderCandidates = (input: CandidateInput): PathCandidate[] => {
	const sorted = sortMemberships(input.memberships);
	const registered = registeredPath(input.ipAddress, sorted);
	if (!input.multiNetwork) {
		const active = sorted.filter((row) => row.active);
		const effective = active.length > 0 ? active : sorted;
		const mesh = effective.find((row) => row.meshIp);
		return [input.connectVia === "mesh" && mesh ? meshPath(mesh) : registered];
	}
	const networks = sorted
		.filter((row) => row.active && row.meshIp)
		.map(meshPath);
	let list: PathCandidate[];
	if (input.connectVia === "public") {
		list = [registered, ...networks];
	} else if (networks.length === 0) {
		// No active network left: only an address on a secure network, or
		// the public address when the organization allows it. Nothing else.
		list = registered.providerId || input.publicFallback ? [registered] : [];
	} else {
		list = [...networks];
		if (registered.providerId || input.publicFallback) list.push(registered);
	}
	const seen = new Set<string>();
	return list.filter((candidate) => {
		if (!candidate.address || seen.has(candidate.address)) return false;
		seen.add(candidate.address);
		return true;
	});
};

export class HostKeyMismatchError extends Error {
	constructor(
		public readonly serverId: string,
		public readonly address?: string,
	) {
		super(
			"The server's SSH host key changed. Dokploy refuses to connect until an admin accepts the new key.",
		);
		this.name = "HostKeyMismatchError";
	}
}

/** Every secure network is off and public fallback isn't allowed. */
export class NoPathError extends Error {
	constructor(public readonly serverId: string) {
		super(
			"No secure network is active for this server and public fallback is off, so Dokploy won't connect.",
		);
		this.name = "NoPathError";
	}
}

/** No key is pinned yet and this path may not pin one. */
export class HostKeyNotPinnedError extends Error {
	constructor(
		public readonly serverId: string,
		public readonly address?: string,
	) {
		super(
			"Dokploy hasn't seen this server's SSH host key yet. It only learns it over the preferred path, which is unreachable right now.",
		);
		this.name = "HostKeyNotPinnedError";
	}
}

/** Errors that mean "nothing answered here", the only ones worth failing over on. */
const CONNECTION_CODES = new Set([
	"ECONNREFUSED",
	"EHOSTUNREACH",
	"ENETUNREACH",
	"EHOSTDOWN",
	"ENETDOWN",
	"ETIMEDOUT",
	"EADDRNOTAVAIL",
]);

/**
 * Whether trying the next address is safe. Anything to do with the host
 * key, authentication or the handshake's cryptography is a hard stop: a man
 * in the middle on one path must not be answered by quietly trying another.
 */
export const isFailoverError = (error: unknown) => {
	if (
		error instanceof HostKeyMismatchError ||
		error instanceof HostKeyNotPinnedError
	) {
		return false;
	}
	if (!error || typeof error !== "object") return false;
	const { code, level } = error as { code?: unknown; level?: unknown };
	if (typeof code === "string" && CONNECTION_CODES.has(code)) return true;
	// ssh2's readyTimeout: nothing completed the handshake in time.
	return level === "client-timeout";
};

/** How long a failed preferred path is left alone before it's tried again. */
export const PROBE_INTERVAL_MS = 60_000;
/** Connect timeout for every address but the last one. */
export const FAILOVER_CONNECT_TIMEOUT_MS = 8_000;
export const DEFAULT_CONNECT_TIMEOUT_MS = 20_000;

export type FailoverState = {
	/** The working failover path. */
	current: PathCandidate;
	preferred: PathCandidate;
	/** When the preferred path last failed. */
	preferredFailedAt: number;
	reason: string;
};

const shared = globalThis as unknown as {
	__abhashSshPaths?: Map<string, FailoverState>;
};
shared.__abhashSshPaths ??= new Map();
const states = shared.__abhashSshPaths;

export const failoverState = (serverId: string) => states.get(serverId) ?? null;

export const resetFailover = (serverId?: string) => {
	if (serverId) states.delete(serverId);
	else states.clear();
};

/**
 * The address to use right now for connections that don't fail over on
 * their own (Docker, file copies): the working failover path while there is
 * one, otherwise the first candidate.
 */
export const currentCandidate = (
	serverId: string,
	candidates: PathCandidate[],
) => {
	const state = states.get(serverId);
	if (candidates.length > 1 && state) {
		const match = candidates.find(
			(candidate) => candidate.address === state.current.address,
		);
		if (match && candidates[0]?.address === state.preferred.address) {
			return match;
		}
	}
	return candidates[0];
};

export type FailoverEvent = {
	serverId: string;
	from: PathCandidate;
	to: PathCandidate;
	reason: string;
};

export type FailoverHooks = {
	/** Dokploy started using a failover path (or moved to another one). */
	onFailover?: (event: FailoverEvent) => Promise<void> | void;
	/** Dokploy is back on the preferred path. */
	onRecover?: (event: FailoverEvent) => Promise<void> | void;
	now?: () => number;
};

export type DialOptions = {
	timeoutMs: number;
	/** Only the preferred path may pin a host key the first time. */
	mayPin: boolean;
};

const describe = (error: unknown) => {
	if (!(error instanceof Error)) return String(error);
	const code = (error as { code?: unknown }).code;
	return typeof code === "string" ? `${code}: ${error.message}` : error.message;
};

const runHook = async (
	hook: ((event: FailoverEvent) => Promise<void> | void) | undefined,
	event: FailoverEvent,
) => {
	try {
		await hook?.(event);
	} catch (error) {
		console.error("[ssh] failover hook:", error);
	}
};

/**
 * Connects to the first address that answers. Only connection-level errors
 * (refused, unreachable, timed out) move on to the next address; a host key
 * mismatch, an unpinned key on a failover path, an authentication failure
 * or any other handshake error stops right there.
 *
 * With one candidate this is a plain connect with the usual timeout. With
 * several, a preferred path that failed is tried again at most once a
 * minute, and the working failover path is used until then.
 */
export const connectWithFailover = async <T>(
	serverId: string,
	candidates: PathCandidate[],
	dial: (candidate: PathCandidate, options: DialOptions) => Promise<T>,
	hooks: FailoverHooks = {},
): Promise<{ result: T; candidate: PathCandidate }> => {
	const [preferred] = candidates;
	if (!preferred) throw new NoPathError(serverId);
	const now = hooks.now ?? Date.now;
	const state = states.get(serverId);
	// A stale state from a different preferred path no longer applies.
	const usable = state && state.preferred.address === preferred.address;

	if (candidates.length === 1) {
		const result = await dial(preferred, {
			timeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
			mayPin: true,
		});
		if (state) {
			states.delete(serverId);
			await runHook(hooks.onRecover, {
				serverId,
				from: state.current,
				to: preferred,
				reason: "back on the preferred path",
			});
		}
		return { result, candidate: preferred };
	}

	const rest = candidates.slice(1);
	if (usable) {
		const index = rest.findIndex(
			(candidate) => candidate.address === state.current.address,
		);
		if (index > 0) rest.unshift(...rest.splice(index, 1));
	}
	const skipPreferred =
		usable && now() - state.preferredFailedAt < PROBE_INTERVAL_MS;
	const order = skipPreferred ? rest : [preferred, ...rest];

	let lastError: unknown;
	let reason = usable ? state.reason : "";
	let preferredFailedAt = usable ? state.preferredFailedAt : 0;
	for (const [index, candidate] of order.entries()) {
		const isPreferred = candidate === preferred;
		const last = index === order.length - 1;
		try {
			const result = await dial(candidate, {
				timeoutMs: last
					? DEFAULT_CONNECT_TIMEOUT_MS
					: FAILOVER_CONNECT_TIMEOUT_MS,
				mayPin: isPreferred,
			});
			if (isPreferred) {
				if (state) {
					states.delete(serverId);
					await runHook(hooks.onRecover, {
						serverId,
						from: state.current,
						to: preferred,
						reason: "back on the preferred path",
					});
				}
			} else {
				const moved = !usable || state.current.address !== candidate.address;
				states.set(serverId, {
					current: candidate,
					preferred,
					preferredFailedAt,
					reason,
				});
				if (moved) {
					await runHook(hooks.onFailover, {
						serverId,
						from: preferred,
						to: candidate,
						reason,
					});
				}
			}
			return { result, candidate };
		} catch (error) {
			if (!isFailoverError(error)) throw error;
			lastError = error;
			if (isPreferred) {
				reason = describe(error);
				preferredFailedAt = now();
			}
		}
	}
	throw lastError;
};

export type HostKeyVerdict = "ok" | "mismatch" | "unpinned";

/**
 * One SSH connection attempt to one address. The host key is checked on
 * every address against the key pinned for the server.
 */
export const dialSsh = (
	serverId: string,
	host: string,
	config: Omit<ConnectConfig, "host" | "hostVerifier" | "readyTimeout">,
	options: {
		timeoutMs: number;
		verify: (key: Buffer) => Promise<HostKeyVerdict>;
	},
) =>
	new Promise<Client>((resolve, reject) => {
		const client = new Client();
		let verdict: HostKeyVerdict = "ok";
		let verifyError: unknown = null;
		client
			.once("ready", () => resolve(client))
			.once("error", (error) => {
				client.end();
				if (verdict === "mismatch") {
					reject(new HostKeyMismatchError(serverId, host));
				} else if (verdict === "unpinned") {
					reject(new HostKeyNotPinnedError(serverId, host));
				} else {
					reject(verifyError ?? error);
				}
			})
			.connect({
				...config,
				host,
				readyTimeout: options.timeoutMs,
				hostVerifier: (key: Buffer, callback?: (ok: boolean) => void) => {
					// ssh2 accepts a callback for async verification.
					void options.verify(key).then(
						(result) => {
							verdict = result;
							callback?.(result === "ok");
						},
						(error) => {
							// Checking failed, so the key is not trusted; this is no
							// connection error and never fails over.
							verifyError = new Error(
								`Couldn't check the host key: ${error instanceof Error ? error.message : error}`,
							);
							callback?.(false);
						},
					);
					return undefined as unknown as boolean;
				},
			});
	});
