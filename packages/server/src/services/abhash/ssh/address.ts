import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { abhashServerMeta } from "../../../db/schema";
import { membershipRange, providerRange } from "../mesh/ranges";
import { meshOrgSettings, serverMemberships } from "../mesh/service";
import {
	currentCandidate,
	NoPathError,
	orderCandidates,
	type PathCandidate,
} from "./paths";

type ServerAddress = {
	serverId: string;
	ipAddress: string;
	organizationId?: string | null;
};

/**
 * Every address Dokploy may use for a server, in the order it tries them.
 * One network (or none): exactly the one address it always used.
 */
export const connectCandidates = async (
	server: ServerAddress,
): Promise<PathCandidate[]> => {
	const [meta, memberships] = await Promise.all([
		db.query.abhashServerMeta.findFirst({
			where: eq(abhashServerMeta.serverId, server.serverId),
			columns: { connectVia: true, organizationId: true },
		}),
		serverMemberships(server.serverId),
	]);
	const organizationId =
		server.organizationId ??
		meta?.organizationId ??
		memberships[0]?.provider.organizationId;
	const settings = organizationId
		? await meshOrgSettings(organizationId)
		: { multiNetwork: false, publicFallback: false };
	return orderCandidates({
		ipAddress: server.ipAddress,
		connectVia: meta?.connectVia === "mesh" ? "mesh" : "public",
		multiNetwork: settings.multiNetwork,
		publicFallback: settings.publicFallback,
		memberships: memberships.map((row) => ({
			providerId: row.providerId,
			name: row.provider.name,
			kind: row.provider.kind,
			meshIp: row.meshIp,
			preferred: row.provider.preferred,
			active: row.provider.active,
			range:
				membershipRange(row.provider, row.meshIp) ??
				providerRange(row.provider),
		})),
	});
};

/**
 * Whether Dokploy reaches a server over the mesh: the server is set to
 * connect that way and has a mesh address to connect to. An address that
 * merely looks like a mesh one doesn't count; the setting decides.
 */
export const meshAddressFor = async (serverId: string) => {
	const meta = await db.query.abhashServerMeta.findFirst({
		where: eq(abhashServerMeta.serverId, serverId),
		columns: { connectVia: true },
	});
	if (meta?.connectVia !== "mesh") return null;
	const memberships = await serverMemberships(serverId);
	const active = memberships.filter((row) => row.provider.active);
	const mesh = (active.length > 0 ? active : memberships).find(
		(row) => row.meshIp,
	);
	return mesh?.meshIp || null;
};

/**
 * The address SSH, Docker and file copies use for a server: the first
 * candidate, or the failover path while the preferred one is down.
 */
export const connectAddress = async (server: ServerAddress) => {
	const candidates = await connectCandidates(server);
	const candidate = currentCandidate(server.serverId, candidates);
	if (!candidate) throw new NoPathError(server.serverId);
	return candidate.address;
};
