import { db } from "@dokploy/server/db";
import {
	apiAssignResourceLimitProfile,
	apiCreateResourceLimitProfile,
	apiRemoveResourceLimitProfile,
	apiResourceLimitService,
	apiSetResourceLimitsOverride,
	apiUpdateResourceLimitProfile,
	applications,
	compose,
	libsql,
	mariadb,
	mongo,
	mysql,
	postgres,
	type ResourceLimitServiceType,
	redis,
} from "@dokploy/server/db/schema";
import { checkServicePermissionAndAccess } from "@dokploy/server/services/permission";
import {
	assignResourceLimitProfile,
	createResourceLimitProfile,
	findResourceLimitProfileById,
	findResourceLimitProfiles,
	findResourceLimitServers,
	getResourceProfileForService,
	removeResourceLimitProfile,
	setResourceLimitsOverride,
	updateResourceLimitProfile,
} from "@dokploy/server/services/resource-limit-profile";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { audit } from "@/server/api/utils/audit";
import {
	adminProcedure,
	createTRPCRouter,
	protectedProcedure,
} from "../../trpc";

const owner = {
	environment: { with: { project: { columns: { organizationId: true } } } },
} as const;

const loadService = (type: ResourceLimitServiceType, id: string) => {
	switch (type) {
		case "application":
			return db.query.applications.findFirst({
				where: eq(applications.applicationId, id),
				with: owner,
			});
		case "compose":
			return db.query.compose.findFirst({
				where: eq(compose.composeId, id),
				with: owner,
			});
		case "postgres":
			return db.query.postgres.findFirst({
				where: eq(postgres.postgresId, id),
				with: owner,
			});
		case "mysql":
			return db.query.mysql.findFirst({
				where: eq(mysql.mysqlId, id),
				with: owner,
			});
		case "mariadb":
			return db.query.mariadb.findFirst({
				where: eq(mariadb.mariadbId, id),
				with: owner,
			});
		case "mongo":
			return db.query.mongo.findFirst({
				where: eq(mongo.mongoId, id),
				with: owner,
			});
		case "redis":
			return db.query.redis.findFirst({
				where: eq(redis.redisId, id),
				with: owner,
			});
		case "libsql":
			return db.query.libsql.findFirst({
				where: eq(libsql.libsqlId, id),
				with: owner,
			});
	}
};

/** Ceilings for memory and CPU per server, and the exceptions an admin allows. */
export const abhashResourceLimitsRouter = createTRPCRouter({
	all: adminProcedure.query(({ ctx }) =>
		findResourceLimitProfiles(ctx.session.activeOrganizationId),
	),
	servers: adminProcedure.query(({ ctx }) =>
		findResourceLimitServers(ctx.session.activeOrganizationId),
	),
	create: adminProcedure
		.input(apiCreateResourceLimitProfile)
		.mutation(async ({ ctx, input }) => {
			const profile = await createResourceLimitProfile(
				ctx.session.activeOrganizationId,
				input,
			);
			await audit(ctx, {
				action: "create",
				resourceType: "resourceLimitProfile",
				resourceId: profile?.resourceLimitProfileId,
				resourceName: input.name,
			});
			return profile;
		}),
	update: adminProcedure
		.input(apiUpdateResourceLimitProfile)
		.mutation(async ({ ctx, input }) => {
			const profile = await updateResourceLimitProfile(
				ctx.session.activeOrganizationId,
				input,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "resourceLimitProfile",
				resourceId: input.resourceLimitProfileId,
				resourceName: input.name,
			});
			return profile;
		}),
	remove: adminProcedure
		.input(apiRemoveResourceLimitProfile)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const profile = await findResourceLimitProfileById(
				organizationId,
				input.resourceLimitProfileId,
			);
			await removeResourceLimitProfile(
				organizationId,
				input.resourceLimitProfileId,
			);
			await audit(ctx, {
				action: "delete",
				resourceType: "resourceLimitProfile",
				resourceId: input.resourceLimitProfileId,
				resourceName: profile.name,
			});
		}),
	assign: adminProcedure
		.input(apiAssignResourceLimitProfile)
		.mutation(async ({ ctx, input }) => {
			await assignResourceLimitProfile(ctx.session.activeOrganizationId, input);
			await audit(ctx, {
				action: "update",
				resourceType: "server",
				resourceId: input.serverId ?? "local",
				metadata: { resourceLimitProfileId: input.resourceLimitProfileId },
			});
		}),
	forService: protectedProcedure
		.input(apiResourceLimitService)
		.query(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.id, {
				service: ["read"],
			});
			const row = await loadService(input.type, input.id);
			if (!row) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Service not found",
				});
			}
			return getResourceProfileForService(ctx, row, input.type);
		}),
	setOverride: protectedProcedure
		.input(apiSetResourceLimitsOverride)
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.id, {
				service: ["read"],
				resourceLimits: ["override"],
			});
			await setResourceLimitsOverride(ctx, input);
			await audit(ctx, {
				action: "update",
				resourceType:
					input.type === "application" || input.type === "compose"
						? input.type
						: "service",
				resourceId: input.id,
				metadata: { resourceLimitsOverride: input.enabled },
			});
		}),
});
