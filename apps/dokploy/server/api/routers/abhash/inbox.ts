import { db } from "@dokploy/server/db";
import { abhashDevopsAccess } from "@dokploy/server/db/schema";
import {
	clearInbox,
	listInbox,
	markInboxRead,
} from "@dokploy/server/services/abhash/inbox";
import { inArray } from "drizzle-orm";
import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "../../trpc";

export const abhashInboxRouter = createTRPCRouter({
	/** The caller's latest items; DevOps requests say whether they still wait for an answer. */
	list: protectedProcedure.query(async ({ ctx }) => {
		const orgId = ctx.session.activeOrganizationId;
		const { items, unread } = await listInbox(orgId, ctx.user.id);
		const refs = items
			.filter((i) => i.event === "devops-access-requested" && i.ref)
			.map((i) => i.ref as string);
		const pending = new Set(
			refs.length
				? (
						await db.query.abhashDevopsAccess.findMany({
							where: inArray(abhashDevopsAccess.id, refs),
							columns: { id: true, status: true },
						})
					)
						.filter((r) => r.status === "pending")
						.map((r) => r.id)
				: [],
		);
		return {
			unread,
			items: items.map((i) => ({
				...i,
				waiting:
					i.event === "devops-access-requested" &&
					!!i.ref &&
					pending.has(i.ref),
			})),
		};
	}),

	markRead: protectedProcedure
		.input(z.object({ ids: z.array(z.string()).max(100).optional() }))
		.mutation(({ ctx, input }) =>
			markInboxRead(ctx.session.activeOrganizationId, ctx.user.id, input.ids),
		),

	clear: protectedProcedure.mutation(({ ctx }) =>
		clearInbox(ctx.session.activeOrganizationId, ctx.user.id),
	),
});
