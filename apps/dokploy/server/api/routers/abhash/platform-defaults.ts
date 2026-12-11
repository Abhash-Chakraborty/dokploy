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
