import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { abhashServerMesh, abhashServerMeta } from "../../../db/schema";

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
	const mesh = await db.query.abhashServerMesh.findFirst({
		where: eq(abhashServerMesh.serverId, serverId),
		columns: { meshIp: true },
	});
	return mesh?.meshIp || null;
};

/** The address SSH, Docker and file copies use for a server. */
export const connectAddress = async (server: {
	serverId: string;
	ipAddress: string;
}) => (await meshAddressFor(server.serverId)) ?? server.ipAddress;
