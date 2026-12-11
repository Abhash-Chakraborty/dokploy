import { eq } from "drizzle-orm";
import { db } from "../../../db";
import {
	abhashServerMesh,
	applications,
	compose,
	server,
} from "../../../db/schema";
import {
	removeTraefikConfig,
	writeTraefikConfig,
} from "../../../utils/traefik/application";
import { getSetting, setSetting } from "../flags";
import { buildEdgeConfig, type EdgeDomain, edgeConfigName } from "./config";

export * from "./config";

const KEY = "edge.servers";

export type EdgeService = {
	appName: string;
	serverId: string | null;
	domains: EdgeDomain[];
};

export const getEdgeServerIds = async (): Promise<string[]> => {
	const stored = await getSetting<unknown>(KEY, []);
	return Array.isArray(stored)
		? stored.filter((id): id is string => typeof id === "string")
		: [];
};

export const isEdgeForwarded = async (serverId: string | null | undefined) =>
	!!serverId && (await getEdgeServerIds()).includes(serverId);

/** The address the main server's Traefik uses to reach a remote one. */
export const edgeTarget = async (serverId: string) => {
	const mesh = await db.query.abhashServerMesh.findFirst({
		where: eq(abhashServerMesh.serverId, serverId),
		columns: { meshIp: true },
	});
	if (mesh?.meshIp) return mesh.meshIp;
	const row = await db.query.server.findFirst({
		where: eq(server.serverId, serverId),
		columns: { ipAddress: true },
	});
	return row?.ipAddress ?? "";
};

/**
 * Rewrites the service's edge file on the main server from its current
 * domains, or removes it when the service's server is not forwarded.
 */
export const syncEdgeRoutes = async (service: EdgeService) => {
	const name = edgeConfigName(service.appName);
	const forwarded = await isEdgeForwarded(service.serverId);
	const config =
		forwarded && service.serverId
			? buildEdgeConfig(
					service.appName,
					service.domains,
					await edgeTarget(service.serverId),
				)
			: null;
	if (config) {
		writeTraefikConfig(config, name);
	} else {
		await removeTraefikConfig(name);
	}
};

export const removeEdgeRoutes = (appName: string) =>
	removeTraefikConfig(edgeConfigName(appName));

export const syncEdgeForApplication = async (applicationId: string) => {
	const row = await db.query.applications.findFirst({
		where: eq(applications.applicationId, applicationId),
		columns: { appName: true, serverId: true },
		with: { domains: true },
	});
	if (row) await syncEdgeRoutes(row);
};

export const syncEdgeForCompose = async (composeId: string) => {
	const row = await db.query.compose.findFirst({
		where: eq(compose.composeId, composeId),
		columns: { appName: true, serverId: true },
		with: { domains: true },
	});
	if (row) await syncEdgeRoutes(row);
};

/** Never lets an edge failure fail the domain change that triggered it. */
export const syncEdgeForDomain = async (target: {
	applicationId?: string | null;
	composeId?: string | null;
}) => {
	try {
		if (target.applicationId)
			await syncEdgeForApplication(target.applicationId);
		else if (target.composeId) await syncEdgeForCompose(target.composeId);
	} catch (error) {
		console.error("Error updating edge routes:", error);
	}
};

export const syncEdgeForServer = async (serverId: string) => {
	const apps = await db.query.applications.findMany({
		where: eq(applications.serverId, serverId),
		columns: { appName: true, serverId: true },
		with: { domains: true },
	});
	const stacks = await db.query.compose.findMany({
		where: eq(compose.serverId, serverId),
		columns: { appName: true, serverId: true },
		with: { domains: true },
	});
	let routed = 0;
	for (const service of [...apps, ...stacks]) {
		await syncEdgeRoutes(service);
		if (service.domains.some((domain) => domain.enabled)) routed += 1;
	}
	return { services: routed };
};

export const setEdgeForwarding = async (
	serverId: string,
	enabled: boolean,
	updatedBy?: string,
) => {
	const current = await getEdgeServerIds();
	const next = enabled
		? [...new Set([...current, serverId])]
		: current.filter((id) => id !== serverId);
	await setSetting(KEY, next, updatedBy);
	return syncEdgeForServer(serverId);
};
