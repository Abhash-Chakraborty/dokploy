import { db } from "@dokploy/server/db";
import { member } from "@dokploy/server/db/schema";
import {
	ALL_AREAS,
	assertDevops,
	DEVOPS_AREAS,
	DURATIONS,
	decideDevopsAccess,
	devopsAccessOf,
	endDevopsAccess,
	findDevopsAccess,
	grantDevopsAccess,
	listDevopsAccess,
	requestDevopsAccess,
} from "@dokploy/server/services/abhash/devops";
import {
	notifyDevopsGranted,
	notifyDevopsRequested,
} from "@dokploy/server/services/abhash/notifications/security-events";
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import {
	createTRPCRouter,
	ownerProcedure,
	protectedProcedure,
} from "../../trpc";

const area = z.enum(ALL_AREAS as [string, ...string[]]) as z.ZodType<
	(typeof ALL_AREAS)[number]
>;
const areas = z.array(area).min(1);
const minutes = z
	.number()
	.int()
	.refine((m) => (DURATIONS as readonly number[]).includes(m), {
		message: `Pick one of ${DURATIONS.join(", ")} minutes`,
	});

const emailOf = async (organizationId: string, userId: string) => {
	const row = await db.query.member.findFirst({
		where: and(
			eq(member.organizationId, organizationId),
			eq(member.userId, userId),
		),
		with: { user: { columns: { email: true } } },
	});
	if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Not a member" });
	return row.user.email;
};

export const abhashDevopsRouter = createTRPCRouter({
	areas: protectedProcedure.query(() =>
		ALL_AREAS.map((key) => ({ key, ...DEVOPS_AREAS[key] })),
	),

	/** What the caller holds now, and their own recent requests. */
	mine: protectedProcedure.query(async ({ ctx }) => {
		const orgId = ctx.session.activeOrganizationId;
		const access = await devopsAccessOf(orgId, ctx.user.id);
		const history = access.owner
			? []
			: (await listDevopsAccess(orgId))
					.filter((r) => r.userId === ctx.user.id)
					.slice(0, 10);
		return { ...access, history };
	}),

	request: protectedProcedure
		.input(
			z.object({
				areas,
				minutes,
				reason: z.string().trim().min(3).max(500),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			if (ctx.actor?.keyId) {
				throw new TRPCError({
					code: "FORBIDDEN",
					message: "DevOps access is asked for by a person, not a key",
				});
			}
			const orgId = ctx.session.activeOrganizationId;
			const row = await requestDevopsAccess({
				organizationId: orgId,
				userId: ctx.user.id,
				...input,
			});
			await audit(ctx, {
				action: "create",
				resourceType: "devopsAccess",
				resourceId: row.id,
				metadata: {
					status: "pending",
					areas: input.areas,
					minutes: input.minutes,
				},
			});
			await notifyDevopsRequested(orgId, {
				email: ctx.user.email,
				areas: input.areas.map((a) => DEVOPS_AREAS[a].label),
				minutes: input.minutes,
				reason: input.reason,
			}).catch(() => 0);
			return row;
		}),

	/**
	 * Proves it is still the caller (the client's verification dialog runs
	 * when this throws) before a terminal connects, since a WebSocket can't
	 * show that dialog itself.
	 */
	unlock: protectedProcedure
		.input(z.object({ area }))
		.mutation(async ({ ctx, input }) => {
			await assertDevops(
				{
					userId: ctx.user.id,
					organizationId: ctx.session.activeOrganizationId,
					sessionId: ctx.session.id,
					viaKey: !!ctx.actor?.keyId,
				},
				input.area,
			);
			return true;
		}),

	list: ownerProcedure.query(({ ctx }) =>
		listDevopsAccess(ctx.session.activeOrganizationId),
	),

	decide: ownerProcedure
		.input(
			z.object({
				id: z.string(),
				approve: z.boolean(),
				areas: areas.optional(),
				minutes: minutes.optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const row = await decideDevopsAccess({
				organizationId: orgId,
				decidedBy: ctx.user.id,
				...input,
			});
			await audit(ctx, {
				action: "update",
				resourceType: "devopsAccess",
				resourceId: row.id,
				metadata: {
					status: row.status,
					areas: row.areas,
					minutes: row.minutes,
				},
			});
			if (row.status === "active") {
				await notifyDevopsGranted(orgId, {
					email: await emailOf(orgId, row.userId),
					areas: row.areas.map((a) => DEVOPS_AREAS[a].label),
					minutes: row.minutes,
					by: ctx.user.email,
				}).catch(() => 0);
			}
			return row;
		}),

	grant: ownerProcedure
		.input(
			z.object({
				userId: z.string(),
				areas,
				// Null makes a standing DevOps mark.
				minutes: minutes.nullable(),
				reason: z.string().trim().max(500).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const email = await emailOf(orgId, input.userId);
			const row = await grantDevopsAccess({
				organizationId: orgId,
				grantedBy: ctx.user.id,
				...input,
			});
			await audit(ctx, {
				action: "create",
				resourceType: "devopsAccess",
				resourceId: row.id,
				resourceName: email,
				metadata: {
					status: "active",
					areas: input.areas,
					minutes: input.minutes,
				},
			});
			await notifyDevopsGranted(orgId, {
				email,
				areas: input.areas.map((a) => DEVOPS_AREAS[a].label),
				minutes: input.minutes,
				by: ctx.user.email,
			}).catch(() => 0);
			return row;
		}),

	end: ownerProcedure
		.input(z.object({ id: z.string() }))
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			await findDevopsAccess(orgId, input.id);
			const row = await endDevopsAccess({
				organizationId: orgId,
				id: input.id,
				endedBy: ctx.user.id,
			});
			await audit(ctx, {
				action: "update",
				resourceType: "devopsAccess",
				resourceId: row.id,
				metadata: { status: row.status },
			});
			return row;
		}),
});
