import { TRPCError } from "@trpc/server";
import { asc, eq, sql } from "drizzle-orm";
import { db } from "../../db";
import {
	destinations,
	environments,
	projects,
	registry,
} from "../../db/schema";
import {
	checkEnvironmentAccess,
	checkServiceAccess,
	checkServicePermissionAndAccess,
	findMemberByUserId,
	type PermissionCtx,
} from "../permission";

const passes = (check: Promise<unknown>) =>
	check.then(
		() => true,
		() => false,
	);

const projectOf = async (environmentId: string) => {
	const row = await db.query.environments.findFirst({
		where: eq(environments.environmentId, environmentId),
		columns: { projectId: true },
	});
	if (!row) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "Environment not found",
		});
	}
	return row.projectId;
};

/**
 * Moving a service into an environment puts a new service there, so it needs
 * what creating one there needs (service:create on the target's project), not
 * only a look at the environment.
 */
export const assertCanCreateServiceIn = async (
	ctx: PermissionCtx,
	environmentId: string,
) => {
	await checkEnvironmentAccess(ctx, environmentId, "read");
	await checkServiceAccess(ctx, await projectOf(environmentId), "create");
};

export type MoveTarget = {
	projectId: string;
	name: string;
	environments: { environmentId: string; name: string; isDefault: boolean }[];
};

/** Projects and environments this member may create services in. */
export const serviceCreateTargets = async (
	ctx: PermissionCtx,
): Promise<MoveTarget[]> => {
	const organizationId = ctx.session.activeOrganizationId;
	const row = await findMemberByUserId(ctx.user.id, organizationId);
	const privileged = row.role === "owner" || row.role === "admin";
	const all = await db.query.projects.findMany({
		where: eq(projects.organizationId, organizationId),
		columns: { projectId: true, name: true },
		with: {
			environments: {
				columns: { environmentId: true, name: true, isDefault: true },
			},
		},
		orderBy: asc(projects.name),
	});
	const out: MoveTarget[] = [];
	for (const project of all) {
		if (!privileged && !row.accessedProjects.includes(project.projectId)) {
			continue;
		}
		if (!(await passes(checkServiceAccess(ctx, project.projectId, "create")))) {
			continue;
		}
		const visible = privileged
			? project.environments
			: project.environments.filter((e) =>
					row.accessedEnvironments.includes(e.environmentId),
				);
		if (visible.length === 0) continue;
		out.push({
			projectId: project.projectId,
			name: project.name,
			environments: visible.map((e) => ({
				environmentId: e.environmentId,
				name: e.name,
				isDefault: e.isDefault,
			})),
		});
	}
	return out;
};

const BACKUP_ACTIONS = ["create", "update", "restore"] as const;

/**
 * Destination names for a backup picker. Members who may set up or restore a
 * backup of this service need to choose where it goes, but not the
 * destinations' credentials, which stay behind destination:read.
 */
export const destinationsForService = async (
	ctx: PermissionCtx,
	serviceId: string,
	kind: "backup" | "volumeBackup",
) => {
	let allowed = false;
	for (const action of BACKUP_ACTIONS) {
		const permissions =
			kind === "backup"
				? { backup: [action] as (typeof BACKUP_ACTIONS)[number][] }
				: { volumeBackup: [action] as (typeof BACKUP_ACTIONS)[number][] };
		if (
			await passes(checkServicePermissionAndAccess(ctx, serviceId, permissions))
		) {
			allowed = true;
			break;
		}
	}
	if (!allowed) {
		throw new TRPCError({
			code: "UNAUTHORIZED",
			message: "You can't back up this service",
		});
	}
	return db
		.select({
			destinationId: destinations.destinationId,
			name: destinations.name,
			encryptionEnabled: destinations.encryptionEnabled,
		})
		.from(destinations)
		.where(eq(destinations.organizationId, ctx.session.activeOrganizationId))
		.orderBy(asc(destinations.name));
};

/** Registry names for the build, cluster and rollback pickers of a service. */
export const registriesForService = async (
	ctx: PermissionCtx,
	serviceId: string,
) => {
	await checkServicePermissionAndAccess(ctx, serviceId, {
		service: ["create"],
	});
	return db
		.select({
			registryId: registry.registryId,
			registryName: registry.registryName,
		})
		.from(registry)
		.where(eq(registry.organizationId, ctx.session.activeOrganizationId))
		.orderBy(asc(registry.registryName));
};

const RUNTIME_TABLES = [
	["application", "applicationId"],
	["compose", "composeId"],
	["postgres", "postgresId"],
	["mysql", "mysqlId"],
	["mariadb", "mariadbId"],
	["mongo", "mongoId"],
	["redis", "redisId"],
	["libsql", "libsqlId"],
] as const;

/** Where a service of any type runs: its Docker app name and server. */
export const serviceRuntime = async (serviceId: string) => {
	const union = sql.join(
		RUNTIME_TABLES.map(
			([table, pk]) =>
				sql`SELECT ${sql.raw(`'${table}'`)} AS type, "appName", "serverId" FROM ${sql.identifier(table)} WHERE ${sql.identifier(pk)} = ${serviceId}`,
		),
		sql` UNION ALL `,
	);
	const rows = await db.execute<{
		type: (typeof RUNTIME_TABLES)[number][0];
		appName: string;
		serverId: string | null;
	}>(sql`${union} LIMIT 1`);
	const row = rows[0];
	if (!row) {
		throw new TRPCError({ code: "NOT_FOUND", message: "Service not found" });
	}
	return row;
};
