import { db } from "@dokploy/server/db";
import { member } from "@dokploy/server/db/schema";
import {
	ALL_AREAS,
	areaLabels,
	assertDevops,
	DEVOPS_AREAS,
	DEVOPS_PAGE,
	DURATIONS,
	decideDevopsAccess,
	devopsAccessOf,
	durationLabel,
	endDevopsAccess,
	findDevopsAccess,
	grantDevopsAccess,
	listDevopsAccess,
	requestDevopsAccess,
} from "@dokploy/server/services/abhash/devops";
import {
	pushInbox,
	settleInboxRef,
} from "@dokploy/server/services/abhash/inbox";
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
			const waiting = (await listDevopsAccess(orgId)).find(
				(r) =>
					r.userId === ctx.user.id &&
					r.status === "pending" &&
					input.areas.every((a) => r.areas.includes(a)),
			);
			if (waiting) {
				throw new TRPCError({
					code: "CONFLICT",
					message: "You already asked for this. It is waiting for the owner.",
				});
			}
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
			await pushInbox(
				orgId,
				{ owner: true },
				{
					event: "devops-access-requested",
					title: `${ctx.user.email} asks for DevOps access`,
					facts: [
						{ name: "Areas", value: areaLabels(input.areas) },
						{ name: "For", value: durationLabel(input.minutes) },
						{ name: "Why", value: input.reason },
					],
					severity: "warning",
					link: DEVOPS_PAGE,
					ref: row.id,
				},
			);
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
			await settleInboxRef(orgId, row.id);
			await pushInbox(
				orgId,
				{ userIds: [row.userId] },
				{
					event:
						row.status === "active"
							? "devops-access-granted"
							: "devops-access-denied",
					title:
						row.status === "active"
							? "Your DevOps access was approved"
							: "Your DevOps access request was declined",
					facts: [
						{ name: "Areas", value: areaLabels(row.areas) },
						...(row.status === "active"
							? [{ name: "For", value: durationLabel(row.minutes) }]
							: []),
						{ name: "By", value: ctx.user.email },
					],
					severity: row.status === "active" ? "info" : "warning",
					link: DEVOPS_PAGE,
					ref: row.id,
				},
			);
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
			await pushInbox(
				orgId,
				{ userIds: [input.userId] },
				{
					event: "devops-access-granted",
					title: "You were given DevOps access",
					facts: [
						{ name: "Areas", value: areaLabels(input.areas) },
						{ name: "For", value: durationLabel(input.minutes) },
						{ name: "By", value: ctx.user.email },
					],
					link: DEVOPS_PAGE,
					ref: row.id,
				},
			);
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
			await settleInboxRef(orgId, row.id);
			if (row.userId !== ctx.user.id) {
				await pushInbox(
					orgId,
					{ userIds: [row.userId] },
					{
						event: "devops-access-ended",
						title:
							row.status === "denied"
								? "Your DevOps access request was declined"
								: "Your DevOps access was ended",
						facts: [
							{ name: "Areas", value: areaLabels(row.areas) },
							{ name: "By", value: ctx.user.email },
						],
						severity: "warning",
						link: DEVOPS_PAGE,
						ref: row.id,
					},
				);
			}
			return row;
		}),
});
