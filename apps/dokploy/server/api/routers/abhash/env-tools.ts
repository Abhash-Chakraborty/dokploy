import { db } from "@dokploy/server/db";
import { environments, projects } from "@dokploy/server/db/schema";
import {
	checkEnvironmentAccess,
	findMemberByUserId,
} from "@dokploy/server/services/permission";
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "../../trpc";

type UsageService = {
	id: string;
	name: string;
	type: string;
	environmentName: string;
};

const serviceKinds = [
	["applications", "applicationId", "application"],
	["compose", "composeId", "compose"],
	["postgres", "postgresId", "postgres"],
	["mysql", "mysqlId", "mysql"],
	["mariadb", "mariadbId", "mariadb"],
	["mongo", "mongoId", "mongo"],
	["redis", "redisId", "redis"],
	["libsql", "libsqlId", "libsql"],
] as const;

const referencePattern = (scope: "project" | "environment") =>
	new RegExp(`\\$\\{\\{${scope}\\.([\\w.-]+)\\}\\}`, "g");

export const collectSharedUsage = (
	scope: "project" | "environment",
	envs: {
		environmentName: string;
		services: { id: string; name: string; type: string; env: string | null }[];
	}[],
) => {
	const usage: Record<string, UsageService[]> = {};
	for (const environment of envs) {
		for (const service of environment.services) {
			const keys = new Set<string>();
			for (const match of (service.env ?? "").matchAll(
				referencePattern(scope),
			)) {
				keys.add(match[1] as string);
			}
			for (const key of keys) {
				const list = usage[key] ?? [];
				usage[key] = list;
				list.push({
					id: service.id,
					name: service.name,
					type: service.type,
					environmentName: environment.environmentName,
				});
			}
		}
	}
	return usage;
};

const serviceColumns = { name: true, env: true } as const;

export const abhashEnvToolsRouter = createTRPCRouter({
	usage: protectedProcedure
		.input(
			z.object({
				scope: z.enum(["project", "environment"]),
				id: z.string().min(1),
			}),
		)
		.query(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			let projectId: string;
			if (input.scope === "environment") {
				await checkEnvironmentAccess(ctx, input.id, "read");
				const environment = await db.query.environments.findFirst({
					where: eq(environments.environmentId, input.id),
					columns: { projectId: true },
				});
				if (!environment) throw new TRPCError({ code: "NOT_FOUND" });
				projectId = environment.projectId;
			} else {
				const project = await db.query.projects.findFirst({
					where: and(
						eq(projects.projectId, input.id),
						eq(projects.organizationId, organizationId),
					),
					columns: { projectId: true },
				});
				if (!project) throw new TRPCError({ code: "NOT_FOUND" });
				projectId = project.projectId;
			}

			const privileged = ctx.user.role === "owner" || ctx.user.role === "admin";
			const memberRecord = privileged
				? null
				: await findMemberByUserId(ctx.user.id, organizationId);
			if (
				memberRecord &&
				input.scope === "project" &&
				!memberRecord.accessedProjects.includes(projectId)
			) {
				throw new TRPCError({
					code: "UNAUTHORIZED",
					message: "You don't have access to this project",
				});
			}

			const rows = await db.query.environments.findMany({
				where:
					input.scope === "environment"
						? eq(environments.environmentId, input.id)
						: eq(environments.projectId, projectId),
				columns: { name: true },
				with: {
					applications: {
						columns: { ...serviceColumns, applicationId: true },
					},
					compose: { columns: { ...serviceColumns, composeId: true } },
					postgres: { columns: { ...serviceColumns, postgresId: true } },
					mysql: { columns: { ...serviceColumns, mysqlId: true } },
					mariadb: { columns: { ...serviceColumns, mariadbId: true } },
					mongo: { columns: { ...serviceColumns, mongoId: true } },
					redis: { columns: { ...serviceColumns, redisId: true } },
					libsql: { columns: { ...serviceColumns, libsqlId: true } },
				},
			});

			const allowed = (id: string) =>
				!memberRecord || memberRecord.accessedServices.includes(id);

			return collectSharedUsage(
				input.scope,
				rows.map((environment) => ({
					environmentName: environment.name,
					services: serviceKinds.flatMap(([list, idKey, type]) =>
						(environment[list] as unknown as Record<string, string | null>[])
							.map((service) => ({
								id: service[idKey] as string,
								name: service.name as string,
								type,
								env: service.env ?? null,
							}))
							.filter((service) => allowed(service.id)),
					),
				})),
			);
		}),
});
