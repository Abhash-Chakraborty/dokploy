import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../../db";
import {
	abhashMeshOrg,
	abhashMeshProvider,
	abhashServerMesh,
	DEFAULT_MESH_SETTINGS,
	type MeshKind,
	type MeshSettings,
	server,
} from "../../../db/schema";
import { resolveSecretRefs } from "../vault/secrets";
import { headscale } from "./headscale";
import { meshInterface } from "./interfaces";
import { netbird } from "./netbird";
import {
	membershipRange,
	providerRange,
	validateMeshRange,
	validPeerIp,
} from "./ranges";
import { tailscale } from "./tailscale";
import type { MeshPeer, MeshProvider } from "./types";

export type ProviderRow = typeof abhashMeshProvider.$inferSelect;
export type MembershipRow = typeof abhashServerMesh.$inferSelect;

export const listProviders = (organizationId: string) =>
	db.query.abhashMeshProvider.findMany({
		where: eq(abhashMeshProvider.organizationId, organizationId),
		orderBy: (provider, { asc }) => [asc(provider.name)],
	});

/** Preferred first, then by name: the order Dokploy tries networks in. */
export const byPreference = <T extends { preferred: boolean; name: string }>(
	rows: T[],
) =>
	[...rows].sort(
		(a, b) =>
			Number(b.preferred) - Number(a.preferred) || a.name.localeCompare(b.name),
	);

/** Every active network of the organization, preferred first. */
export const activeProviders = async (organizationId: string) =>
	byPreference(
		await db.query.abhashMeshProvider.findMany({
			where: and(
				eq(abhashMeshProvider.organizationId, organizationId),
				eq(abhashMeshProvider.active, true),
			),
		}),
	);

/**
 * The network single-network code paths use: the preferred one. With one
 * network that is simply the active provider, as it always was.
 */
export const activeProvider = async (organizationId: string) =>
	(await activeProviders(organizationId))[0];

export const findProvider = async (organizationId: string, id: string) => {
	const row = await db.query.abhashMeshProvider.findFirst({
		where: and(
			eq(abhashMeshProvider.id, id),
			eq(abhashMeshProvider.organizationId, organizationId),
		),
	});
	if (!row) throw new Error("Mesh provider not found");
	return row;
};

const builders: Record<
	MeshKind,
	(context: {
		baseUrl: string;
		token: string;
		settings: MeshSettings;
	}) => MeshProvider
> = { netbird, headscale, tailscale };

/** Builds a client, resolving the API token from the vault just in time. */
export const clientFor = async (row: ProviderRow): Promise<MeshProvider> => {
	const token =
		(await resolveSecretRefs(row.tokenRef, {
			organizationId: row.organizationId,
			projectId: row.organizationId,
		})) ?? "";
	if (!token || token === row.tokenRef) {
		throw new Error(
			`The API token for ${row.name} is not in the vault: set ${row.tokenRef}`,
		);
	}
	return builders[row.kind]({
		baseUrl: row.baseUrl,
		token,
		settings: { ...DEFAULT_MESH_SETTINGS, ...row.settings },
	});
};

export type MeshOrgSettings = {
	multiNetwork: boolean;
	publicFallback: boolean;
};

const ORG_DEFAULTS: MeshOrgSettings = {
	multiNetwork: false,
	publicFallback: false,
};

/** The organization's secure network switches; both off unless turned on. */
export const meshOrgSettings = async (
	organizationId: string,
): Promise<MeshOrgSettings> => {
	const row = await db.query.abhashMeshOrg.findFirst({
		where: eq(abhashMeshOrg.organizationId, organizationId),
	});
	return row
		? { multiNetwork: row.multiNetwork, publicFallback: row.publicFallback }
		: ORG_DEFAULTS;
};

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Runs a change to an organization's networks or switches while holding a
 * lock for that organization, so two admins can't end up with two active
 * networks and the switch off, or a preferred network that is turned off.
 */
const withMeshLock = <T>(organizationId: string, run: (tx: Tx) => Promise<T>) =>
	db.transaction(async (tx) => {
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext(${`abhash-mesh:${organizationId}`}))`,
		);
		return run(tx);
	});

const activeIn = async (tx: Tx, organizationId: string) =>
	byPreference(
		await tx.query.abhashMeshProvider.findMany({
			where: and(
				eq(abhashMeshProvider.organizationId, organizationId),
				eq(abhashMeshProvider.active, true),
			),
		}),
	);

const settingsIn = async (
	tx: Tx,
	organizationId: string,
): Promise<MeshOrgSettings> => {
	const row = await tx.query.abhashMeshOrg.findFirst({
		where: eq(abhashMeshOrg.organizationId, organizationId),
	});
	return row
		? { multiNetwork: row.multiNetwork, publicFallback: row.publicFallback }
		: ORG_DEFAULTS;
};

const providerIn = async (tx: Tx, organizationId: string, id: string) => {
	const row = await tx.query.abhashMeshProvider.findFirst({
		where: and(
			eq(abhashMeshProvider.id, id),
			eq(abhashMeshProvider.organizationId, organizationId),
		),
	});
	if (!row) throw new Error("Mesh provider not found");
	return row;
};

export const saveMeshOrgSettings = (
	organizationId: string,
	change: Partial<MeshOrgSettings>,
) =>
	withMeshLock(organizationId, async (tx) => {
		const next = { ...(await settingsIn(tx, organizationId)), ...change };
		if (!next.multiNetwork) {
			if ((await activeIn(tx, organizationId)).length > 1) {
				throw new Error(
					"More than one network is active. Turn off all but one first.",
				);
			}
			// Public fallback only exists between several networks.
			next.publicFallback = false;
		}
		await tx
			.insert(abhashMeshOrg)
			.values({ organizationId, ...next, updatedAt: new Date() })
			.onConflictDoUpdate({
				target: abhashMeshOrg.organizationId,
				set: { ...next, updatedAt: new Date() },
			});
		return next;
	});

/**
 * Makes one provider the only active (and preferred) one, or turns them all
 * off. Only database flags change: no server leaves a network because of it.
 */
export const setActiveProvider = async (
	organizationId: string,
	id: string | null,
) => {
	await withMeshLock(organizationId, async (tx) => {
		await tx
			.update(abhashMeshProvider)
			.set({ active: false, preferred: false })
			.where(eq(abhashMeshProvider.organizationId, organizationId));
		if (id) {
			await tx
				.update(abhashMeshProvider)
				.set({ active: true, preferred: true })
				.where(
					and(
						eq(abhashMeshProvider.id, id),
						eq(abhashMeshProvider.organizationId, organizationId),
					),
				);
		}
	});
	return activeProvider(organizationId);
};

/**
 * Turns one network on or off without touching the others. Needs the
 * organization's "more than one secure network" switch for a second one.
 * Like setActiveProvider, it only changes flags.
 */
export const setProviderActive = async (
	organizationId: string,
	id: string,
	active: boolean,
) => {
	await withMeshLock(organizationId, async (tx) => {
		const target = await providerIn(tx, organizationId, id);
		const others = (await activeIn(tx, organizationId)).filter(
			(row) => row.id !== id,
		);
		if (active) {
			if (
				others.length > 0 &&
				!(await settingsIn(tx, organizationId)).multiNetwork
			) {
				throw new Error(
					"Turn on “Use more than one secure network” to have a second network active",
				);
			}
			await tx
				.update(abhashMeshProvider)
				.set({ active: true, preferred: others.every((row) => !row.preferred) })
				.where(eq(abhashMeshProvider.id, target.id));
			return;
		}
		await tx
			.update(abhashMeshProvider)
			.set({ active: false, preferred: false })
			.where(eq(abhashMeshProvider.id, target.id));
		const next = others[0];
		if (next && !others.some((row) => row.preferred)) {
			await tx
				.update(abhashMeshProvider)
				.set({ preferred: true })
				.where(eq(abhashMeshProvider.id, next.id));
		}
	});
	return activeProviders(organizationId);
};

/** Picks the network Dokploy tries first. It has to be active. */
export const setPreferredProvider = async (
	organizationId: string,
	id: string,
) => {
	await withMeshLock(organizationId, async (tx) => {
		const target = await providerIn(tx, organizationId, id);
		if (!target.active) throw new Error("Turn this network on first");
		await tx
			.update(abhashMeshProvider)
			.set({ preferred: false })
			.where(eq(abhashMeshProvider.organizationId, organizationId));
		await tx
			.update(abhashMeshProvider)
			.set({ preferred: true })
			.where(eq(abhashMeshProvider.id, target.id));
	});
	return activeProviders(organizationId);
};

export const meshName = (serverName: string) =>
	`dokploy-${serverName
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/^-+|-+$/g, "")}`.slice(0, 60);

export type Membership = MembershipRow & { provider: ProviderRow };

/** A server's memberships with their networks, preferred network first. */
export const serverMemberships = async (
	serverId: string,
): Promise<Membership[]> => {
	const rows = await db.query.abhashServerMesh.findMany({
		where: eq(abhashServerMesh.serverId, serverId),
	});
	if (rows.length === 0) return [];
	const providers = await db.query.abhashMeshProvider.findMany({
		where: inArray(
			abhashMeshProvider.id,
			rows.map((row) => row.providerId),
		),
	});
	const byId = new Map(providers.map((row) => [row.id, row]));
	const joined = rows.flatMap((row) => {
		const provider = byId.get(row.providerId);
		return provider ? [{ ...row, provider }] : [];
	});
	return joined.sort(
		(a, b) =>
			Number(b.provider.active) - Number(a.provider.active) ||
			Number(b.provider.preferred) - Number(a.provider.preferred) ||
			a.provider.name.localeCompare(b.provider.name),
	);
};

/**
 * The memberships that count for a server: those in active networks. With
 * no network active, whatever is recorded still counts, as it always did.
 */
export const effectiveMemberships = (memberships: Membership[]) => {
	const active = memberships.filter((row) => row.provider.active);
	return active.length > 0 ? active : memberships;
};

/**
 * "The server's mesh" for single-network code paths: its membership in the
 * preferred network. With one network that is its only membership.
 */
export const serverMesh = async (serverId: string, providerId?: string) => {
	const memberships = await serverMemberships(serverId);
	if (providerId) {
		return memberships.find((row) => row.providerId === providerId);
	}
	return effectiveMemberships(memberships)[0];
};

export type MeshNetwork = {
	providerId: string;
	name: string;
	kind: MeshKind;
	preferred: boolean;
	range: string;
	/** Dokploy's own address on this network, when known. */
	controlIp: string | null;
	/** The interface its traffic arrives on; null when it isn't known. */
	interface: string | null;
};

/** Every active network of the organization with its range, preferred first. */
export const orgNetworks = async (
	organizationId: string,
): Promise<MeshNetwork[]> => {
	const providers = await activeProviders(organizationId);
	if (providers.length === 0) return [];
	const members = await db.query.abhashServerMesh.findMany({
		where: inArray(
			abhashServerMesh.providerId,
			providers.map((row) => row.id),
		),
		columns: { providerId: true, meshIp: true },
	});
	return providers.map((provider) => {
		const range = providerRange(
			provider,
			members
				.filter((row) => row.providerId === provider.id)
				.map((row) => row.meshIp),
		);
		return {
			providerId: provider.id,
			name: provider.name,
			kind: provider.kind,
			preferred: provider.preferred,
			range,
			controlIp: validPeerIp(provider.settings?.controlPeerIp, range),
			interface: meshInterface(provider),
		};
	});
};

/** The address ranges of the organization's active networks. */
export const meshRangesFor = async (organizationId: string) => [
	...new Set((await orgNetworks(organizationId)).map((row) => row.range)),
];

/** A server's networks with the range each stands for, preferred first. */
export const serverNetworks = async (serverId: string) =>
	effectiveMemberships(await serverMemberships(serverId)).flatMap((row) => {
		const range = membershipRange(row.provider, row.meshIp);
		if (!range) return [];
		return [
			{
				providerId: row.providerId,
				name: row.provider.name,
				kind: row.provider.kind,
				preferred: row.provider.preferred,
				active: row.provider.active,
				meshIp: row.meshIp as string,
				range,
				controlIp: validPeerIp(row.provider.settings?.controlPeerIp, range),
				interface: meshInterface(row.provider),
			},
		];
	});

/** NetBird's range from its API, or null when it can't be read or isn't safe. */
/**
 * NetBird's range from its API. `ok` is false when the request failed, so
 * a temporary error keeps the cached range; an answer without a usable
 * range clears it.
 */
const readNetworkRange = async (client: MeshProvider) => {
	if (!client.networkRange) return { ok: false, range: null };
	try {
		return { ok: true, range: validateMeshRange(await client.networkRange()) };
	} catch {
		return { ok: false, range: null };
	}
};

const syncProvider = async (
	provider: ProviderRow,
	servers: { serverId: string; name: string; ipAddress: string }[],
) => {
	const client = await clientFor(provider);
	const peers: MeshPeer[] = await client.listPeers();
	let matched = 0;
	for (const row of servers) {
		const existing = await db.query.abhashServerMesh.findFirst({
			where: and(
				eq(abhashServerMesh.serverId, row.serverId),
				eq(abhashServerMesh.providerId, provider.id),
			),
		});
		const peer =
			peers.find((candidate) => candidate.id === existing?.peerId) ??
			peers.find((candidate) => candidate.name === meshName(row.name)) ??
			peers.find((candidate) => candidate.ip === row.ipAddress) ??
			peers.find((candidate) => candidate.hostname === row.name);
		if (!peer) continue;
		matched++;
		const values = {
			peerId: peer.id,
			meshIp: peer.ip,
			meshHostname: peer.hostname ?? peer.name,
			status: peer.connected
				? ("connected" as const)
				: ("disconnected" as const),
			clientVersion: peer.version ?? null,
			lastSeenAt: peer.lastSeen ? new Date(peer.lastSeen) : new Date(),
		};
		await db
			.insert(abhashServerMesh)
			.values({
				serverId: row.serverId,
				providerId: provider.id,
				adopted: !existing,
				joinedAt: existing?.joinedAt ?? null,
				...values,
			})
			.onConflictDoUpdate({
				target: [abhashServerMesh.serverId, abhashServerMesh.providerId],
				set: values,
			});
	}
	// Cache the range and Dokploy's own address: the firewall and the
	// lock-out guard need them without calling the provider.
	// Only these two cached fields are written, on top of whatever the row
	// holds now, so a settings save during the sync isn't undone.
	const patch: Partial<MeshSettings> = {};
	const remove: (keyof MeshSettings)[] = [];
	const settings: MeshSettings = {
		...DEFAULT_MESH_SETTINGS,
		...provider.settings,
	};
	if (provider.kind === "netbird") {
		const reported = await readNetworkRange(client);
		if (reported.ok && reported.range) {
			patch.networkRange = reported.range;
			settings.networkRange = reported.range;
		} else if (reported.ok) {
			remove.push("networkRange");
			delete settings.networkRange;
		}
	}
	const range = providerRange(
		{ kind: provider.kind, settings },
		peers.map((peer) => peer.ip),
	);
	const controlIp = validPeerIp(
		peers.find((peer) => peer.id === provider.controlPeerId)?.ip,
		range,
	);
	if (controlIp) patch.controlPeerIp = controlIp;
	else remove.push("controlPeerIp");
	let next = sql`coalesce(${abhashMeshProvider.settings}, '{}'::jsonb)`;
	for (const key of remove) next = sql`(${next} - ${key}::text)`;
	next = sql`(${next} || ${JSON.stringify(patch)}::jsonb)`;
	await db
		.update(abhashMeshProvider)
		.set({ lastSyncAt: new Date(), lastSyncError: null, settings: next })
		.where(
			and(
				eq(abhashMeshProvider.id, provider.id),
				// Results from an endpoint the admin has since changed are dropped.
				eq(abhashMeshProvider.baseUrl, provider.baseUrl),
			),
		);
	return { matched, peers: peers.length };
};

const orgServers = (organizationId: string) =>
	db.query.server.findMany({
		where: eq(server.organizationId, organizationId),
		columns: { serverId: true, name: true, ipAddress: true },
	});

/** Syncs one network only, for the periodic watch that goes network by network. */
export const syncNetwork = async (provider: ProviderRow) =>
	syncProvider(provider, await orgServers(provider.organizationId));

/**
 * Syncs one network and nothing else, noting a failure on that network the
 * way syncPeers does.
 */
export const syncOneNetwork = async (provider: ProviderRow) => {
	try {
		return await syncNetwork(provider);
	} catch (error) {
		await db
			.update(abhashMeshProvider)
			.set({
				lastSyncError: error instanceof Error ? error.message : String(error),
			})
			.where(eq(abhashMeshProvider.id, provider.id));
		throw error;
	}
};

/**
 * Matches each active network's peers to Dokploy's servers, so a server
 * already in a mesh (like the machine Dokploy runs on) is adopted instead
 * of re-enrolled.
 */
export const syncPeers = async (organizationId: string) => {
	const providers = await activeProviders(organizationId);
	if (providers.length === 0) return { matched: 0, peers: 0 };
	const servers = await orgServers(organizationId);
	const total = { matched: 0, peers: 0 };
	let firstError: unknown = null;
	let succeeded = 0;
	for (const provider of providers) {
		try {
			const result = await syncProvider(provider, servers);
			total.matched += result.matched;
			total.peers += result.peers;
			succeeded++;
		} catch (error) {
			firstError ??= error;
			await db
				.update(abhashMeshProvider)
				.set({
					lastSyncError: error instanceof Error ? error.message : String(error),
				})
				.where(eq(abhashMeshProvider.id, provider.id));
		}
	}
	// One network failing must not hide the others; all failing is an error.
	if (firstError && succeeded === 0) throw firstError;
	return total;
};
