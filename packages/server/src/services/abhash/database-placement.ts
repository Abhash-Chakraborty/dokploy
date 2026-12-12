import { eq } from "drizzle-orm";
import { db } from "../../db";
import { server } from "../../db/schema";
import { getAccessibleServerIds } from "../server";
import { getPlatformDefaults } from "./platform-defaults";
import { placeInPool } from "./scale/pool";

export type DatabaseServerCandidate = {
	serverId: string;
	organizationId: string;
	serverStatus: string | null;
	serverType: string | null;
};

/**
 * A request that names a server, or says null for the Dokploy server, keeps
 * its choice. Only a request that leaves it out gets the default, and only
 * when that server is still usable by this person.
 */
export const chooseDatabaseServer = (
	requested: string | null | undefined,
	options: {
		defaultServer: DatabaseServerCandidate | null;
		organizationId: string;
		accessible: Set<string>;
	},
): string | null | undefined => {
	if (requested !== undefined) return requested;
	const candidate = options.defaultServer;
	if (!candidate) return undefined;
	if (candidate.organizationId !== options.organizationId) return undefined;
	if (candidate.serverStatus !== "active") return undefined;
	if (candidate.serverType === "build") return undefined;
	if (!options.accessible.has(candidate.serverId)) return undefined;
	return candidate.serverId;
};

export const applyDefaultDatabaseServer = async (
	requested: string | null | undefined,
	session: { userId: string; activeOrganizationId: string },
) => {
	if (requested !== undefined) return requested;
	const accessible = await getAccessibleServerIds(session);
	const pooled = await placeInPool(session.activeOrganizationId, accessible);
	if (pooled?.best) return pooled.best.serverId;
	const { defaultDatabaseServerId } = await getPlatformDefaults();
	if (!defaultDatabaseServerId) return undefined;
	const defaultServer =
		(await db.query.server.findFirst({
			where: eq(server.serverId, defaultDatabaseServerId),
			columns: {
				serverId: true,
				organizationId: true,
				serverStatus: true,
				serverType: true,
			},
		})) ?? null;
	return chooseDatabaseServer(requested, {
		defaultServer,
		organizationId: session.activeOrganizationId,
		accessible,
	});
};
