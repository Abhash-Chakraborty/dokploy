import { db } from "@dokploy/server/db";
import { server } from "@dokploy/server/db/schema";
import {
	applyFollow,
	createReplica,
	describeServers,
	describeSpread,
	findReplica,
	getAutoscale,
	latestDatabaseMove,
	listReplicas,
	placeInPool,
	planFollow,
	previewDatabaseMove,
	promoteReplica,
	removeReplica,
	saveAutoscale,
	setApplicationReplicas,
	setPoolMember,
	startDatabaseMove,
} from "@dokploy/server/services/abhash/scale";
import { findApplicationById } from "@dokploy/server/services/application";
import { findMariadbById } from "@dokploy/server/services/mariadb";
import { findMongoById } from "@dokploy/server/services/mongo";
import { findMySqlById } from "@dokploy/server/services/mysql";
import { checkServicePermissionAndAccess } from "@dokploy/server/services/permission";
import { findPostgresById } from "@dokploy/server/services/postgres";
import { findRedisById } from "@dokploy/server/services/redis";
import { getAccessibleServerIds } from "@dokploy/server/services/server";
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import {
	adminProcedure,
	createTRPCRouter,
	protectedProcedure,
} from "../../trpc";

const engine = z.enum(["postgres", "mysql", "mariadb", "mongo", "redis"]);
type Engine = z.infer<typeof engine>;
const replicaEngine = z.enum(["postgres", "redis"]);

type Ctx = {
	session: { userId: string; activeOrganizationId: string };
	user: { id: string };
};

const findDatabase = async (kind: Engine, id: string) => {
	const row =
		kind === "postgres"
			? await findPostgresById(id)
			: kind === "mysql"
				? await findMySqlById(id)
				: kind === "mariadb"
					? await findMariadbById(id)
					: kind === "mongo"
						? await findMongoById(id)
						: await findRedisById(id);
	return {
		name: row.name,
		appName: row.appName,
		serverId: row.serverId ?? null,
		externalPort: row.externalPort ?? null,
	};
};

const reachableServer = async (ctx: Ctx, serverId: string | null) => {
	if (!serverId) return;
	const row = await db.query.server.findFirst({
		where: and(
			eq(server.serverId, serverId),
			eq(server.organizationId, ctx.session.activeOrganizationId),
		),
		columns: { serverId: true },
	});
	const accessible = await getAccessibleServerIds(ctx.session);
	if (!row || !accessible.has(serverId)) {
		throw new TRPCError({ code: "NOT_FOUND", message: "Server not found" });
	}
};

const asBadRequest = (error: unknown): never => {
	if (error instanceof TRPCError) throw error;
	throw new TRPCError({
		code: "BAD_REQUEST",
		message: error instanceof Error ? error.message : String(error),
	});
};

export const abhashScaleRouter = createTRPCRouter({
	/** Every deploy server with its databases, room and pool membership. */
	pool: protectedProcedure
		.input(
			z.object({ fresh: z.boolean().default(false) }).default({ fresh: false }),
		)
		.query(async ({ ctx, input }) => {
			const accessible = await getAccessibleServerIds(ctx.session);
			const servers = await describeServers(ctx.session.activeOrganizationId, {
				accessible,
				fresh: input.fresh,
			});
			const placement = await placeInPool(
				ctx.session.activeOrganizationId,
				accessible,
			);
			return {
				servers,
				next: placement?.best
					? {
							serverId: placement.best.serverId,
							name: placement.best.name,
							reason: placement.best.reason,
						}
					: null,
			};
		}),

	setPool: adminProcedure
		.input(z.object({ serverId: z.string().min(1), inPool: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			await reachableServer(ctx, input.serverId);
			await setPoolMember(
				ctx.session.activeOrganizationId,
				input.serverId,
				input.inPool,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "server",
				resourceId: input.serverId,
				metadata: { databasePool: input.inPool },
			});
			return { ok: true };
		}),

	/** Where a new database lands when the create dialog leaves the server alone. */
	placement: protectedProcedure.query(async ({ ctx }) => {
		const accessible = await getAccessibleServerIds(ctx.session);
		const result = await placeInPool(
			ctx.session.activeOrganizationId,
			accessible,
		);
		if (!result) return null;
		return {
			best: result.best
				? {
						serverId: result.best.serverId,
						name: result.best.name,
						reason: result.best.reason,
					}
				: null,
			candidates: result.scored.map((candidate) => ({
				serverId: candidate.serverId,
				name: candidate.name,
				reason: candidate.reason,
				usable: candidate.usable,
			})),
		};
	}),

	movePreview: protectedProcedure
		.input(
			z.object({
				engine,
				databaseId: z.string().min(1),
				targetServerId: z.string().min(1).nullable(),
			}),
		)
		.query(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.databaseId, {
				service: ["create"],
			});
			await reachableServer(ctx, input.targetServerId);
			return previewDatabaseMove(input).catch(asBadRequest);
		}),

	move: protectedProcedure
		.input(
			z.object({
				engine,
				databaseId: z.string().min(1),
				targetServerId: z.string().min(1).nullable(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.databaseId, {
				service: ["create", "delete"],
				deployment: ["create"],
			});
			await reachableServer(ctx, input.targetServerId);
			const database = await findDatabase(input.engine, input.databaseId);
			if (database.serverId === input.targetServerId) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "The database is already on that server",
				});
			}
			const started = await startDatabaseMove({
				organizationId: ctx.session.activeOrganizationId,
				engine: input.engine,
				databaseId: input.databaseId,
				sourceServerId: database.serverId,
				targetServerId: input.targetServerId,
			});
			await audit(ctx, {
				action: "move",
				resourceType: "service",
				resourceId: input.databaseId,
				resourceName: database.name,
				metadata: {
					method: started.method,
					targetServerId: input.targetServerId,
				},
			});
			return started;
		}),

	moveStatus: protectedProcedure
		.input(z.object({ databaseId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.databaseId, {
				service: ["read"],
			});
			return (
				(await latestDatabaseMove(
					input.databaseId,
					ctx.session.activeOrganizationId,
				)) ?? null
			);
		}),

	/** Services whose env names this database's internal host. */
	followPlan: protectedProcedure
		.input(z.object({ engine, databaseId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.databaseId, {
				service: ["read"],
			});
			const database = await findDatabase(input.engine, input.databaseId);
			return planFollow({
				organizationId: ctx.session.activeOrganizationId,
				engine: input.engine,
				appName: database.appName,
				databaseServerId: database.serverId,
				externalPort: database.externalPort,
			});
		}),

	followApply: protectedProcedure
		.input(
			z.object({
				engine,
				databaseId: z.string().min(1),
				services: z
					.array(
						z.object({
							serviceType: z.enum(["application", "compose"]),
							serviceId: z.string().min(1),
						}),
					)
					.min(1)
					.max(200),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.databaseId, {
				service: ["read"],
			});
			for (const service of input.services) {
				await checkServicePermissionAndAccess(ctx, service.serviceId, {
					envVars: ["write"],
					deployment: ["create"],
				});
			}
			const database = await findDatabase(input.engine, input.databaseId);
			const plan = await planFollow({
				organizationId: ctx.session.activeOrganizationId,
				engine: input.engine,
				appName: database.appName,
				databaseServerId: database.serverId,
				externalPort: database.externalPort,
			});
			const result = await applyFollow(plan, input.services, database.appName);
			await audit(ctx, {
				action: "redeploy",
				resourceType: "service",
				resourceId: input.databaseId,
				resourceName: database.name,
				metadata: { followers: result.redeploying },
			});
			return result;
		}),

	replicas: protectedProcedure
		.input(z.object({ engine: replicaEngine, primaryId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.primaryId, {
				service: ["read"],
			});
			return listReplicas(ctx.session.activeOrganizationId, input.primaryId);
		}),

	createReplica: protectedProcedure
		.input(
			z.object({
				engine: replicaEngine,
				primaryId: z.string().min(1),
				serverId: z.string().min(1).nullable(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.primaryId, {
				service: ["create"],
			});
			await reachableServer(ctx, input.serverId);
			const replica = await createReplica({
				organizationId: ctx.session.activeOrganizationId,
				...input,
			}).catch(asBadRequest);
			await audit(ctx, {
				action: "create",
				resourceType: "service",
				resourceId: input.primaryId,
				resourceName: replica.appName,
				metadata: { replica: true, serverId: input.serverId },
			});
			return replica;
		}),

	promoteReplica: protectedProcedure
		.input(z.object({ replicaId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const replica = await findReplica(
				ctx.session.activeOrganizationId,
				input.replicaId,
			);
			await checkServicePermissionAndAccess(ctx, replica.primaryId, {
				service: ["create", "delete"],
			});
			await promoteReplica(replica).catch(asBadRequest);
			await audit(ctx, {
				action: "update",
				resourceType: "service",
				resourceId: replica.primaryId,
				resourceName: replica.appName,
				metadata: { promoted: true },
			});
			return { ok: true };
		}),

	removeReplica: protectedProcedure
		.input(z.object({ replicaId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const replica = await findReplica(
				ctx.session.activeOrganizationId,
				input.replicaId,
			);
			await checkServicePermissionAndAccess(ctx, replica.primaryId, {
				service: ["delete"],
			});
			await removeReplica(replica).catch(asBadRequest);
			await audit(ctx, {
				action: "delete",
				resourceType: "service",
				resourceId: replica.primaryId,
				resourceName: replica.appName,
				metadata: { replica: true },
			});
			return { ok: true };
		}),

	autoscale: protectedProcedure
		.input(z.object({ applicationId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				service: ["read"],
			});
			const [settings, spread] = await Promise.all([
				getAutoscale(input.applicationId),
				describeSpread(input.applicationId).catch(() => null),
			]);
			return { settings: settings ?? null, spread };
		}),

	saveAutoscale: protectedProcedure
		.input(
			z
				.object({
					applicationId: z.string().min(1),
					enabled: z.boolean(),
					minReplicas: z.number().int().min(1).max(50),
					maxReplicas: z.number().int().min(1).max(50),
					cpuTarget: z.number().int().min(5).max(800).nullable(),
					memoryTarget: z.number().int().min(5).max(100).nullable(),
					cooldownSeconds: z.number().int().min(60).max(3600),
				})
				.refine((value) => value.maxReplicas >= value.minReplicas, {
					message: "The maximum must be at least the minimum",
				})
				.refine(
					(value) =>
						!value.enabled ||
						value.cpuTarget !== null ||
						value.memoryTarget !== null,
					{ message: "Set a CPU or memory target" },
				),
		)
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				service: ["create"],
				deployment: ["create"],
			});
			const { applicationId, ...settings } = input;
			const app = await findApplicationById(applicationId);
			const saved = await saveAutoscale(
				ctx.session.activeOrganizationId,
				applicationId,
				settings,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: applicationId,
				resourceName: app.name,
				metadata: { autoscale: settings },
			});
			return saved;
		}),

	/** A manual scale, through the same path the autoscaler uses. */
	scaleNow: protectedProcedure
		.input(
			z.object({
				applicationId: z.string().min(1),
				replicas: z.number().int().min(1).max(50),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				deployment: ["create"],
			});
			const app = await findApplicationById(input.applicationId);
			await setApplicationReplicas(input.applicationId, input.replicas).catch(
				asBadRequest,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: input.applicationId,
				resourceName: app.name,
				metadata: { replicas: input.replicas },
			});
			return { ok: true };
		}),
});
