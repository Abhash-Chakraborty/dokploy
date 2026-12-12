import {
	abortCanary,
	type BlueGreenApp,
	BlueGreenStateError,
	cancelBlueGreen,
	describeBlueGreen,
	finishBlueGreen,
	getRolloutTimeline,
	loadBlueGreenApp,
	pauseCanary,
	promoteCanary,
	resumeCanary,
	saveBlueGreenSettings,
	switchBack,
	switchToNext,
} from "@dokploy/server/services/abhash/blue-green";
import { findDeploymentById } from "@dokploy/server/services/deployment";
import { checkServicePermissionAndAccess } from "@dokploy/server/services/permission";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import { createTRPCRouter, protectedProcedure } from "../../trpc";

const target = z.object({ applicationId: z.string().min(1) });

const asBadRequest = (error: unknown): never => {
	if (error instanceof BlueGreenStateError) {
		throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
	}
	throw error;
};

type Ctx = Parameters<typeof checkServicePermissionAndAccess>[0] &
	Parameters<typeof audit>[0];

/** Moving traffic is a deploy, so it takes the same permission as one. */
const forDeploy = async (ctx: Ctx, applicationId: string) => {
	await checkServicePermissionAndAccess(ctx, applicationId, {
		deployment: ["create"],
	});
	return loadBlueGreenApp(applicationId);
};

const act =
	(
		step:
			| "switch"
			| "switchBack"
			| "finish"
			| "cancel"
			| "pause"
			| "resume"
			| "promote"
			| "abort",
		run: (app: BlueGreenApp) => Promise<unknown>,
	) =>
	async ({ ctx, input }: { ctx: Ctx; input: z.infer<typeof target> }) => {
		const app = await forDeploy(ctx, input.applicationId);
		await run(app).catch(asBadRequest);
		await audit(ctx, {
			action: "update",
			resourceType: "application",
			resourceId: app.applicationId,
			resourceName: app.name,
			metadata: { blueGreen: step },
		});
		return describeBlueGreen(app);
	};

export const abhashBlueGreenRouter = createTRPCRouter({
	status: protectedProcedure.input(target).query(async ({ ctx, input }) => {
		await checkServicePermissionAndAccess(ctx, input.applicationId, {
			deployment: ["read"],
		});
		return describeBlueGreen(await loadBlueGreenApp(input.applicationId));
	}),

	save: protectedProcedure
		.input(
			target.extend({
				enabled: z.boolean().optional(),
				strategy: z.enum(["rolling", "blue_green", "canary"]).optional(),
				canarySteps: z
					.array(z.number().int().min(1).max(100))
					.min(1)
					.max(10)
					.optional(),
				canaryStepMinutes: z.number().int().min(1).max(120).optional(),
				canarySticky: z.boolean().optional(),
				canaryMaxErrorPercent: z.number().min(0).max(100).optional(),
				canaryErrorRatio: z.number().min(1).max(20).optional(),
				canaryLatencyRatio: z.number().min(1).max(20).optional(),
				canaryMinRequests: z.number().int().min(1).max(100_000).optional(),
				canaryLowTraffic: z.enum(["continue", "hold"]).optional(),
				releaseCommand: z.string().max(2000).nullable().optional(),
				releaseTimeoutSeconds: z.number().int().min(10).max(7200).optional(),
				drainSeconds: z.number().int().min(0).max(600).optional(),
				healthPath: z
					.string()
					.trim()
					.min(1)
					.max(512)
					.regex(/^\/[^\s]*$/, "Start the path with / and leave out spaces"),
				healthTimeoutSeconds: z.number().int().min(30).max(1800),
				askBeforeSwitch: z.boolean(),
				keepMinutes: z.number().int().min(0).max(1440),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				service: ["create"],
				deployment: ["create"],
			});
			const { applicationId, ...settings } = input;
			const app = await loadBlueGreenApp(applicationId);
			await saveBlueGreenSettings(
				ctx.session.activeOrganizationId,
				app,
				settings,
			).catch(asBadRequest);
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: applicationId,
				resourceName: app.name,
				metadata: { blueGreen: settings },
			});
			return describeBlueGreen(app);
		}),

	switch: protectedProcedure
		.input(target)
		.mutation(act("switch", switchToNext)),
	switchBack: protectedProcedure
		.input(target)
		.mutation(act("switchBack", switchBack)),
	finish: protectedProcedure
		.input(target)
		.mutation(act("finish", finishBlueGreen)),
	cancel: protectedProcedure
		.input(target)
		.mutation(act("cancel", cancelBlueGreen)),
	pause: protectedProcedure.input(target).mutation(act("pause", pauseCanary)),
	resume: protectedProcedure
		.input(target)
		.mutation(act("resume", resumeCanary)),
	promote: protectedProcedure
		.input(target)
		.mutation(act("promote", promoteCanary)),
	abort: protectedProcedure.input(target).mutation(act("abort", abortCanary)),

	timeline: protectedProcedure
		.input(z.object({ deploymentId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const deployment = await findDeploymentById(input.deploymentId).catch(
				() => null,
			);
			if (!deployment?.applicationId) return null;
			await checkServicePermissionAndAccess(ctx, deployment.applicationId, {
				deployment: ["read"],
			});
			return getRolloutTimeline(input.deploymentId);
		}),
});
