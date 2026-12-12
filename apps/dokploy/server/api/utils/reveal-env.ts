import { db } from "@dokploy/server/db";
import {
	applications,
	compose,
	environments,
	libsql,
	mariadb,
	mongo,
	mysql,
	postgres,
	projects,
	redis,
} from "@dokploy/server/db/schema";
import { rbacV2Enabled } from "@dokploy/server/services/abhash/rbac";
import { secretsHiddenAt } from "@dokploy/server/services/abhash/rbac/resolver";
import {
	checkEnvironmentAccess,
	checkPermission,
	checkServicePermissionAndAccess,
	findMemberByUserId,
} from "@dokploy/server/services/permission";
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";

const SERVICE_TABLES = {
	application: [applications, "applicationId"],
	compose: [compose, "composeId"],
	postgres: [postgres, "postgresId"],
	mysql: [mysql, "mysqlId"],
	mariadb: [mariadb, "mariadbId"],
	mongo: [mongo, "mongoId"],
	redis: [redis, "redisId"],
	libsql: [libsql, "libsqlId"],
} as const;

type ServiceTarget = keyof typeof SERVICE_TABLES;

export const revealTarget = z.enum([
	"application",
	"compose",
	"postgres",
	"mysql",
	"mariadb",
	"mongo",
	"redis",
	"libsql",
	"project",
	"environment",
]);

export type RevealedEnv = {
	env: string;
	buildArgs: string | null;
	buildSecrets: string | null;
	previewEnv: string | null;
	previewBuildArgs: string | null;
	previewBuildSecrets: string | null;
};

const forbidden = () =>
	new TRPCError({
		code: "FORBIDDEN",
		message: "You can see the names of these variables but not their values",
	});

const requireRight = async (check: () => Promise<unknown>) => {
	try {
		await check();
	} catch (error) {
		if (error instanceof TRPCError && error.code === "NOT_FOUND") throw error;
		throw forbidden();
	}
};

type Ctx = Parameters<typeof checkPermission>[0] & {
	user: { id: string; role: string; email: string };
	abhashRedact?: { secrets: boolean; revealed?: boolean };
};

const assertReveal = async (
	ctx: Ctx,
	target: z.infer<typeof revealTarget>,
	id: string,
) => {
	const v2 = await rbacV2Enabled();
	if (target === "environment") {
		await checkEnvironmentAccess(ctx, id, "read");
		if (v2) {
			if (await secretsHiddenAt(ctx, { type: "environment", id })) {
				throw forbidden();
			}
			return;
		}
		await requireRight(() =>
			checkPermission(ctx, { environmentEnvVars: ["reveal"] }),
		);
		return;
	}
	if (target === "project") {
		const project = await db.query.projects.findFirst({
			where: and(
				eq(projects.projectId, id),
				eq(projects.organizationId, ctx.session.activeOrganizationId),
			),
			columns: { projectId: true },
		});
		if (!project) {
			throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
		}
		if (v2) {
			if (await secretsHiddenAt(ctx, { type: "project", id })) {
				throw forbidden();
			}
			return;
		}
		if (ctx.user.role !== "owner" && ctx.user.role !== "admin") {
			const me = await findMemberByUserId(
				ctx.user.id,
				ctx.session.activeOrganizationId,
			);
			if (!me.accessedProjects.includes(id)) throw forbidden();
		}
		await requireRight(() =>
			checkPermission(ctx, { projectEnvVars: ["reveal"] }),
		);
		return;
	}
	await requireRight(() =>
		checkServicePermissionAndAccess(ctx, id, { envVars: ["reveal"] }),
	);
};

const loadEnv = async (
	target: z.infer<typeof revealTarget>,
	id: string,
): Promise<{ name: string; values: RevealedEnv }> => {
	const empty = {
		buildArgs: null,
		buildSecrets: null,
		previewEnv: null,
		previewBuildArgs: null,
		previewBuildSecrets: null,
	};
	if (target === "project") {
		const row = await db.query.projects.findFirst({
			where: eq(projects.projectId, id),
		});
		if (!row) throw new TRPCError({ code: "NOT_FOUND" });
		return { name: row.name, values: { ...empty, env: row.env ?? "" } };
	}
	if (target === "environment") {
		const row = await db.query.environments.findFirst({
			where: eq(environments.environmentId, id),
		});
		if (!row) throw new TRPCError({ code: "NOT_FOUND" });
		return { name: row.name, values: { ...empty, env: row.env ?? "" } };
	}
	if (target === "application") {
		const row = await db.query.applications.findFirst({
			where: eq(applications.applicationId, id),
		});
		if (!row) throw new TRPCError({ code: "NOT_FOUND" });
		return {
			name: row.appName,
			values: {
				env: row.env ?? "",
				buildArgs: row.buildArgs,
				buildSecrets: row.buildSecrets,
				previewEnv: row.previewEnv,
				previewBuildArgs: row.previewBuildArgs,
				previewBuildSecrets: row.previewBuildSecrets,
			},
		};
	}
	const [table, column] = SERVICE_TABLES[target as ServiceTarget];
	const rows = (await db
		.select()
		.from(table)
		.where(eq((table as never)[column], id))
		.limit(1)) as { appName: string; env: string | null }[];
	const row = rows[0];
	if (!row) throw new TRPCError({ code: "NOT_FOUND" });
	return { name: row.appName, values: { ...empty, env: row.env ?? "" } };
};

export type RevealInput = { target: z.infer<typeof revealTarget>; id: string };

/**
 * The one way variable values reach the browser. Needs the reveal right at
 * the target, and every call lands in the audit log.
 */
export const revealVariables = async (
	ctx: Ctx & Parameters<typeof audit>[0],
	input: RevealInput,
): Promise<RevealedEnv> => {
	await assertReveal(ctx, input.target, input.id);
	const { name, values } = await loadEnv(input.target, input.id);
	await audit(ctx, {
		action: "reveal",
		resourceType:
			input.target === "project" ||
			input.target === "environment" ||
			input.target === "application" ||
			input.target === "compose"
				? input.target
				: "service",
		resourceId: input.id,
		resourceName: name,
		metadata: { note: "Variable values revealed", target: input.target },
	});
	if (ctx.abhashRedact) ctx.abhashRedact.revealed = true;
	return values;
};
