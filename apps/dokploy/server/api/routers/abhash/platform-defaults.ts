import {
	getHostRoles,
	getPressure,
	HOST_TARGET,
	saveHostRoles,
} from "@dokploy/server/services/abhash/builds/placement";
import {
	getPlatformDefaults,
	platformDefaultsSchema,
	savePlatformDefaults,
} from "@dokploy/server/services/abhash/platform-defaults";
import { findRegistryById } from "@dokploy/server/services/registry";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
	adminProcedure,
	createTRPCRouter,
	protectedProcedure,
} from "../../trpc";

export const abhashPlatformDefaultsRouter = createTRPCRouter({
	// Every signed-in page reads its refresh rates from here.
	get: protectedProcedure.query(() => getPlatformDefaults()),
	save: adminProcedure
		.input(platformDefaultsSchema)
		.mutation(async ({ ctx, input }) => {
			await savePlatformDefaults(input, ctx.user.id);
			return getPlatformDefaults();
		}),
	setDefaultRegistry: adminProcedure
		.input(z.object({ registryId: z.string().min(1).nullable() }))
		.mutation(async ({ ctx, input }) => {
			if (input.registryId) {
				const registry = await findRegistryById(input.registryId);
				if (registry.organizationId !== ctx.session.activeOrganizationId)
					throw new TRPCError({ code: "NOT_FOUND" });
			}
			const current = await getPlatformDefaults();
			await savePlatformDefaults(
				{ ...current, defaultRegistryId: input.registryId ?? undefined },
				ctx.user.id,
			);
			return getPlatformDefaults();
		}),
	hostRoles: protectedProcedure.query(async () => ({
		...(await getHostRoles()),
		pressure: await getPressure(HOST_TARGET),
	})),
	saveHostRoles: adminProcedure
		.input(z.object({ build: z.boolean(), deploy: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			await saveHostRoles(input, ctx.user.id);
			return getHostRoles();
		}),
});
