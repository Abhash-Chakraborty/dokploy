import { eq, sql } from "drizzle-orm";
import { IS_CLOUD } from "../../constants";
import { db } from "../../db";
import { server } from "../../db/schema";
import { getWebServerSettings } from "../web-server-settings";
import { SERVICE_TABLES } from "./rbac/scope";

export type ServiceServer = {
	/** Null when the service runs on the Dokploy server itself. */
	serverId: string | null;
	name: string;
	ipAddress: string | null;
	status: "active" | "inactive";
	serverType: "deploy" | "build" | "both" | null;
	local: boolean;
};

/**
 * The server a service runs on, with only what someone who may read the
 * service needs: its name, address and status. Null for an unknown service.
 */
export const serverOfService = async (
	serviceId: string,
): Promise<ServiceServer | null> => {
	const union = sql.join(
		SERVICE_TABLES.map(
			([table, pk]) =>
				sql`SELECT "serverId" FROM ${sql.identifier(table)} WHERE ${sql.identifier(pk)} = ${serviceId}`,
		),
		sql` UNION ALL `,
	);
	const rows = await db.execute<{ serverId: string | null }>(
		sql`${union} LIMIT 1`,
	);
	const found = rows[0];
	if (!found) return null;
	if (!found.serverId) {
		const settings = IS_CLOUD ? null : await getWebServerSettings();
		return {
			serverId: null,
			name: "Dokploy server",
			ipAddress: settings?.serverIp ?? null,
			status: "active",
			serverType: null,
			local: true,
		};
	}
	const row = await db.query.server.findFirst({
		where: eq(server.serverId, found.serverId),
		columns: {
			serverId: true,
			name: true,
			ipAddress: true,
			serverStatus: true,
			serverType: true,
		},
	});
	if (!row) return null;
	return {
		serverId: row.serverId,
		name: row.name,
		ipAddress: row.ipAddress,
		status: row.serverStatus,
		serverType: row.serverType,
		local: false,
	};
};
