import { IS_CLOUD } from "@dokploy/server/constants";
import {
	CleanupBusyError,
	cleanupHistory,
	cleanupPreview,
	cleanupSummary,
	currentCleanup,
	getPressurePolicy,
	listOrphanVolumes,
	removeOrphanVolume,
	setPressurePolicy,
	startCleanup,
} from "@dokploy/server/services/abhash/cleanup/runs";
import {
	getCleanupSteps,
	isValidProtectPattern,
	setCleanupSteps,
} from "@dokploy/server/services/abhash/cleanup/steps";
import {
	assertServerAccess,
	findServerById,
	getAccessibleServerIds,
} from "@dokploy/server/services/server";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import { adminProcedure, createTRPCRouter } from "../../trpc";

const target = z.object({ serverId: z.string().min(1).nullable() });

type Session = { userId: string; activeOrganizationId: string };

const checkTarget = async (session: Session, serverId: string | null) => {
	await assertServerAccess(session, serverId);
	if (!serverId) return { serverId: null, name: "Dokploy host" };
	const row = await findServerById(serverId);
	if (row.organizationId !== session.activeOrganizationId) {
		throw new TRPCError({ code: "NOT_FOUND", message: "Server not found" });
	}
	if (!row.sshKeyId) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "This server has no SSH key, so Dokploy can't clean it",
		});
	}
	return { serverId, name: row.name };
};

const asBadRequest = (error: unknown): never => {
	if (error instanceof TRPCError) throw error;
	throw new TRPCError({
		code: error instanceof CleanupBusyError ? "CONFLICT" : "BAD_REQUEST",
		message: error instanceof Error ? error.message : String(error),
	});
};

export const abhashCleanupRouter = createTRPCRouter({
	/** Past runs on one server, newest first, with what each freed. */
	history: adminProcedure
		.input(
			target.extend({ limit: z.number().int().min(1).max(100).optional() }),
		)
		.query(async ({ ctx, input }) => {
			await assertServerAccess(ctx.session, input.serverId);
			return {
				policy: await getPressurePolicy(input.serverId),
				runs: await cleanupHistory(
					ctx.session.activeOrganizationId,
					input.serverId,
					input.limit,
				),
			};
		}),

	/** The last week across every server this person can reach. */
	summary: adminProcedure.query(async ({ ctx }) => {
		const accessible = await getAccessibleServerIds(ctx.session);
		const summary = await cleanupSummary(
			ctx.session.activeOrganizationId,
			null,
		);
		return { ...summary, servers: accessible.size + (IS_CLOUD ? 0 : 1) };
	}),

	/** What a cleanup would remove right now. Reads only. */
	preview: adminProcedure.input(target).query(async ({ ctx, input }) => {
		await checkTarget(ctx.session, input.serverId);
		return cleanupPreview(input.serverId).catch(asBadRequest);
	}),

	/** The newest "Clean now" run on a server with each step's state, or null. */
	current: adminProcedure.input(target).query(async ({ ctx, input }) => {
		await assertServerAccess(ctx.session, input.serverId);
		return currentCleanup(ctx.session.activeOrganizationId, input.serverId);
	}),

	/** Starts a cleanup in the background; follow it with `current`. */
	run: adminProcedure.input(target).mutation(async ({ ctx, input }) => {
		const { name } = await checkTarget(ctx.session, input.serverId);
		const actor = ctx.actor ?? {
			type: "user" as const,
			id: ctx.user.id,
			name: ctx.user.email,
		};
		const result = await startCleanup(
			{
				organizationId: ctx.session.activeOrganizationId,
				serverId: input.serverId,
				serverName: name,
			},
			actor,
		).catch(asBadRequest);
		await audit(ctx, {
			action: "run",
			resourceType: "server",
			resourceId: input.serverId ?? undefined,
			resourceName: name,
			metadata: { cleanup: true, approval: !!result.approvalId },
		});
		return result;
	}),

	setPolicy: adminProcedure
		.input(
			target.extend({
				enabled: z.boolean(),
				threshold: z.number().int().min(50).max(98),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { name } = await checkTarget(ctx.session, input.serverId);
			const policy = await setPressurePolicy(
				input.serverId,
				{ enabled: input.enabled, threshold: input.threshold },
				ctx.user.id,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "server",
				resourceId: input.serverId ?? undefined,
				resourceName: name,
				metadata: {
					cleanupOnPressure: input.enabled,
					threshold: input.threshold,
				},
			});
			return policy;
		}),

	/** Which Docker leftovers this server's cleanups may remove. */
	steps: adminProcedure.input(target).query(async ({ ctx, input }) => {
		await assertServerAccess(ctx.session, input.serverId);
		return getCleanupSteps(input.serverId);
	}),

	setSteps: adminProcedure
		.input(
			target.extend({
				containers: z.boolean(),
				images: z.enum(["off", "dangling", "unused"]),
				imageAgeHours: z
					.number()
					.int()
					.min(1)
					.max(24 * 365),
				buildCache: z.boolean(),
				buildCacheAgeHours: z
					.number()
					.int()
					.min(1)
					.max(24 * 365),
				buildCacheGb: z.number().int().min(0).max(10_000),
				volumes: z.boolean(),
				protect: z
					.array(
						z.string().trim().refine(isValidProtectPattern, {
							message:
								'Patterns may only use letters, digits, ".", "_", "-", "*" and "?"',
						}),
					)
					.max(50),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await assertServerAccess(ctx.session, input.serverId);
			const { serverId, ...steps } = input;
			const name = serverId
				? (await findServerById(serverId)).name
				: "Dokploy host";
			const saved = await setCleanupSteps(
				serverId,
				{ ...steps, protect: [...new Set(steps.protect)] },
				ctx.user.id,
			).catch(asBadRequest);
			await audit(ctx, {
				action: "update",
				resourceType: "server",
				resourceId: serverId ?? undefined,
				resourceName: name,
				metadata: {
					cleanupSteps: {
						containers: saved.containers,
						images: saved.images,
						buildCache: saved.buildCache,
						volumes: saved.volumes,
						protect: saved.protect.length,
					},
				},
			});
			return saved;
		}),

	orphanVolumes: adminProcedure.input(target).query(async ({ ctx, input }) => {
		await checkTarget(ctx.session, input.serverId);
		return listOrphanVolumes(input.serverId).catch(asBadRequest);
	}),

	removeVolume: adminProcedure
		.input(target.extend({ name: z.string().min(1).max(255) }))
		.mutation(async ({ ctx, input }) => {
			const { name } = await checkTarget(ctx.session, input.serverId);
			const result = await removeOrphanVolume(input.serverId, input.name).catch(
				asBadRequest,
			);
			await audit(ctx, {
				action: "delete",
				resourceType: "server",
				resourceId: input.serverId ?? undefined,
				resourceName: name,
				metadata: { volume: input.name },
			});
			return result;
		}),
});
