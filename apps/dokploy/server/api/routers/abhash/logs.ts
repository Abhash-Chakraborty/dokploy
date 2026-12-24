import { db } from "@dokploy/server/db";
import { deployments } from "@dokploy/server/db/schema";
import {
	LOG_LEVELS,
	type LogFilter,
} from "@dokploy/server/services/abhash/logs/search";
import { readServerLog } from "@dokploy/server/services/abhash/logs/server-log";
import {
	LOG_SERVICE_KINDS,
	type LogServiceKind,
	searchContainerLogs,
	searchDeploymentLogs,
} from "@dokploy/server/services/abhash/logs/sources";
import {
	getPlatformDefaults,
	savePlatformDefaults,
} from "@dokploy/server/services/abhash/platform-defaults";
import { findDeploymentOwnerById } from "@dokploy/server/services/deployment";
import { checkServiceAccess } from "@dokploy/server/services/permission";
import { TRPCError } from "@trpc/server";
import { desc, eq, isNotNull, or } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import { assertDeploymentAccess } from "@/server/api/utils/deployment-access";
import {
	adminProcedure,
	createTRPCRouter,
	protectedProcedure,
	withPermission,
} from "../../trpc";

const filterInput = z.object({
	text: z.string().max(200).optional(),
	level: z.enum(LOG_LEVELS).optional(),
	since: z.string().datetime().optional(),
	until: z.string().datetime().optional(),
	limit: z.number().int().min(1).max(2000).default(500),
});

const toFilter = (input: z.infer<typeof filterInput>): LogFilter => ({
	text: input.text,
	level: input.level,
	since: input.since ? new Date(input.since) : null,
	until: input.until ? new Date(input.until) : null,
	limit: input.limit,
});

const serviceInput = filterInput.extend({
	kind: z.enum(LOG_SERVICE_KINDS),
	serviceId: z.string().min(1),
});

type ServiceRow = {
	id: string;
	kind: LogServiceKind;
	name: string;
	project: string;
	environment: string;
};

const withProject = {
	columns: { name: true },
	with: { project: { columns: { name: true, organizationId: true } } },
} as const;

export const abhashLogsRouter = createTRPCRouter({
	services: withPermission("service", "read").query(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		const columns = { name: true } as const;
		const [apps, composes, pg, my, maria, mongo, redis] = await Promise.all([
			db.query.applications.findMany({
				columns: { ...columns, applicationId: true },
				with: { environment: withProject },
			}),
			db.query.compose.findMany({
				columns: { ...columns, composeId: true },
				with: { environment: withProject },
			}),
			db.query.postgres.findMany({
				columns: { ...columns, postgresId: true },
				with: { environment: withProject },
			}),
			db.query.mysql.findMany({
				columns: { ...columns, mysqlId: true },
				with: { environment: withProject },
			}),
			db.query.mariadb.findMany({
				columns: { ...columns, mariadbId: true },
				with: { environment: withProject },
			}),
			db.query.mongo.findMany({
				columns: { ...columns, mongoId: true },
				with: { environment: withProject },
			}),
			db.query.redis.findMany({
				columns: { ...columns, redisId: true },
				with: { environment: withProject },
			}),
		]);
		const rows: ServiceRow[] = [];
		const add = (
			kind: LogServiceKind,
			list: {
				name: string;
				environment: {
					name: string;
					project: { name: string; organizationId: string };
				};
			}[],
			idOf: (row: never) => string,
		) => {
			for (const row of list) {
				if (row.environment.project.organizationId !== organizationId) continue;
				rows.push({
					id: idOf(row as never),
					kind,
					name: row.name,
					project: row.environment.project.name,
					environment: row.environment.name,
				});
			}
		};
		add(
			"application",
			apps,
			(row: { applicationId: string }) => row.applicationId,
		);
		add("compose", composes, (row: { composeId: string }) => row.composeId);
		add("postgres", pg, (row: { postgresId: string }) => row.postgresId);
		add("mysql", my, (row: { mysqlId: string }) => row.mysqlId);
		add("mariadb", maria, (row: { mariadbId: string }) => row.mariadbId);
		add("mongo", mongo, (row: { mongoId: string }) => row.mongoId);
		add("redis", redis, (row: { redisId: string }) => row.redisId);

		const privileged = ctx.user.role === "owner" || ctx.user.role === "admin";
		const visible = privileged
			? rows
			: (
					await Promise.all(
						rows.map((row) =>
							checkServiceAccess(ctx, row.id, "read").then(
								() => row,
								() => null,
							),
						),
					)
				).filter((row): row is ServiceRow => row !== null);
		return visible.sort(
			(a, b) =>
				a.project.localeCompare(b.project) || a.name.localeCompare(b.name),
		);
	}),

	deployments: withPermission("deployment", "read")
		.input(serviceInput.extend({ kind: z.enum(["application", "compose"]) }))
		.query(async ({ ctx, input }) => {
			await checkServiceAccess(ctx, input.serviceId, "read");
			return searchDeploymentLogs(input.kind, input.serviceId, {
				...toFilter(input),
				limit: Math.min(input.limit, 200),
			});
		}),

	/** The newest deployments of every service the caller may open. */
	recent: withPermission("deployment", "read").query(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		const service = {
			columns: { name: true },
			with: { environment: withProject },
		} as const;
		const rows = await db.query.deployments.findMany({
			columns: {
				deploymentId: true,
				title: true,
				status: true,
				createdAt: true,
				applicationId: true,
				composeId: true,
			},
			where: or(
				isNotNull(deployments.applicationId),
				isNotNull(deployments.composeId),
			),
			with: { application: service, compose: service },
			orderBy: desc(deployments.createdAt),
			limit: 200,
		});
		const privileged = ctx.user.role === "owner" || ctx.user.role === "admin";
		const access = new Map<string, Promise<boolean>>();
		const mayOpen = (id: string) => {
			if (privileged) return true;
			let pending = access.get(id);
			if (!pending) {
				pending = checkServiceAccess(ctx, id, "read").then(
					() => true,
					() => false,
				);
				access.set(id, pending);
			}
			return pending;
		};
		const recent = [];
		for (const row of rows) {
			const owner = row.application ?? row.compose;
			const serviceId = row.applicationId ?? row.composeId;
			if (!owner || !serviceId) continue;
			if (owner.environment.project.organizationId !== organizationId) continue;
			if (!(await mayOpen(serviceId))) continue;
			recent.push({
				deploymentId: row.deploymentId,
				title: row.title,
				status: row.status,
				createdAt: row.createdAt,
				serviceId,
				service: owner.name,
				project: owner.environment.project.name,
			});
			if (recent.length === 25) break;
		}
		return recent;
	}),

	/** One deployment's state, for agents that wait on a deploy. */
	deploymentStatus: protectedProcedure
		.input(z.object({ deploymentId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			await assertDeploymentAccess(
				ctx,
				await findDeploymentOwnerById(input.deploymentId),
				"read",
			);
			const row = await db.query.deployments.findFirst({
				where: eq(deployments.deploymentId, input.deploymentId),
				columns: {
					deploymentId: true,
					title: true,
					status: true,
					errorMessage: true,
					createdAt: true,
					startedAt: true,
					finishedAt: true,
					applicationId: true,
					composeId: true,
				},
			});
			if (!row)
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Deployment not found",
				});
			return row;
		}),

	containers: withPermission("service", "read")
		.input(serviceInput)
		.query(async ({ ctx, input }) => {
			await checkServiceAccess(ctx, input.serviceId, "read");
			return searchContainerLogs(input.kind, input.serviceId, toFilter(input));
		}),

	server: adminProcedure.input(filterInput).query(async ({ input }) => {
		const { logs } = await getPlatformDefaults();
		return {
			...(await readServerLog(toFilter(input), {
				retentionDays: logs.retentionDays,
			})),
			retentionDays: logs.retentionDays,
		};
	}),

	setRetention: adminProcedure
		.input(z.object({ retentionDays: z.number().int().min(1).max(365) }))
		.mutation(async ({ ctx, input }) => {
			const current = await getPlatformDefaults();
			await savePlatformDefaults(
				{ ...current, logs: { retentionDays: input.retentionDays } },
				ctx.user.id,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "settings",
				resourceName: "log retention",
			});
			return { retentionDays: input.retentionDays };
		}),
});
