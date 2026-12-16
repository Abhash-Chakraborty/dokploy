import {
	containerKill,
	containerRestart,
	containerStart,
	containerStop,
	findComposeById,
	getConfig,
	getContainersByAppNameMatch,
	getServiceContainersByAppName,
} from "@dokploy/server";
import { getHostRoles } from "@dokploy/server/services/abhash/builds/placement";
import {
	destinationsForService,
	registriesForService,
	serviceCreateTargets,
	serviceRuntime,
} from "@dokploy/server/services/abhash/service-scope";
import { checkServicePermissionAndAccess } from "@dokploy/server/services/permission";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import { createTRPCRouter, protectedProcedure } from "../../trpc";
import { containerIdRegex } from "../docker";

const composeContainer = z.object({
	composeId: z.string().min(1),
	containerId: z
		.string()
		.min(1)
		.regex(containerIdRegex, "Invalid container id."),
});

/**
 * The compose's own container, so a right on one service never reaches
 * another service's containers on the same host.
 */
const ownContainer = async (composeId: string, containerId: string) => {
	const compose = await findComposeById(composeId);
	const containers = await getContainersByAppNameMatch(
		compose.appName,
		compose.composeType,
		compose.serverId ?? undefined,
	);
	if (!containers.some((c) => c.containerId === containerId)) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "This container doesn't belong to the service",
		});
	}
	return compose;
};

const runAction = (
	action: "restart" | "start" | "stop" | "kill",
	containerId: string,
	serverId?: string,
) => {
	if (action === "restart") return containerRestart(containerId, serverId);
	if (action === "start") return containerStart(containerId, serverId);
	if (action === "stop") return containerStop(containerId, serverId);
	return containerKill(containerId, serverId);
};

/**
 * Per-service versions of organization-wide lookups, for members whose
 * rights stop at a project, environment or service.
 */
export const abhashServiceScopeRouter = createTRPCRouter({
	createTargets: protectedProcedure.query(({ ctx }) =>
		serviceCreateTargets(ctx),
	),

	// The host is a create target only while it runs services; create calls
	// refuse it otherwise, so the server pickers leave it out.
	hostRunsServices: protectedProcedure.query(
		async () => (await getHostRoles()).deploy,
	),

	destinations: protectedProcedure
		.input(
			z.object({
				serviceId: z.string().min(1),
				kind: z.enum(["backup", "volumeBackup"]),
			}),
		)
		.query(({ ctx, input }) =>
			destinationsForService(ctx, input.serviceId, input.kind),
		),

	registries: protectedProcedure
		.input(z.object({ serviceId: z.string().min(1) }))
		.query(({ ctx, input }) => registriesForService(ctx, input.serviceId)),

	swarmTasks: protectedProcedure
		.input(z.object({ serviceId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.serviceId, {
				logs: ["read"],
			});
			const runtime = await serviceRuntime(input.serviceId);
			return getServiceContainersByAppName(
				runtime.appName,
				runtime.serverId ?? undefined,
			);
		}),

	containerConfig: protectedProcedure
		.input(composeContainer)
		.query(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.composeId, {
				service: ["read"],
			});
			const compose = await ownContainer(input.composeId, input.containerId);
			const config = await getConfig(input.containerId, compose.serverId);
			const seesEnv = await checkServicePermissionAndAccess(
				ctx,
				input.composeId,
				{ envVars: ["read"] },
			).then(
				() => true,
				() => false,
			);
			// docker inspect carries the container's environment.
			if (!seesEnv && config?.Config?.Env) {
				return { ...config, Config: { ...config.Config, Env: [] } };
			}
			return config;
		}),

	containerAction: protectedProcedure
		.input(
			composeContainer.extend({
				action: z.enum(["restart", "start", "stop", "kill"]),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.composeId, {
				deployment: ["create"],
			});
			const compose = await ownContainer(input.composeId, input.containerId);
			await runAction(
				input.action,
				input.containerId,
				compose.serverId ?? undefined,
			);
			await audit(ctx, {
				action: input.action === "start" ? "start" : "stop",
				resourceType: "docker",
				resourceId: input.containerId,
				resourceName: compose.appName,
			});
		}),
});
