import {
	NOTIFY_EVENT_GROUPS,
	NOTIFY_EVENTS,
	notifyEvent,
} from "@dokploy/server/services/abhash/notifications/catalog";
import {
	createChannelRule,
	getChannelForkEvents,
	listChannelRules,
	listOrganizationRules,
	removeChannelRule,
	setChannelForkEvents,
	updateChannelRule,
} from "@dokploy/server/services/abhash/notifications/rules";
import { sendFactsNotification } from "@dokploy/server/services/abhash/notify";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { createTRPCRouter, withPermission } from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";

const eventKeys = z
	.array(z.string())
	.max(NOTIFY_EVENTS.length)
	.refine((keys) => keys.every((key) => notifyEvent(key)), {
		message: "Unknown event",
	});

const ruleFields = z.object({
	name: z.string().trim().min(1).max(80),
	events: eventKeys.refine((keys) => keys.length > 0, {
		message: "Pick at least one event",
	}),
	projectIds: z.array(z.string()).nullable(),
	enabled: z.boolean().optional(),
});

const asBadRequest = async <T>(run: () => Promise<T>) => {
	try {
		return await run();
	} catch (error) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: error instanceof Error ? error.message : String(error),
		});
	}
};

export const abhashNotificationRulesRouter = createTRPCRouter({
	catalog: withPermission("notification", "read").query(() => ({
		groups: NOTIFY_EVENT_GROUPS,
		events: NOTIFY_EVENTS,
	})),
	forChannel: withPermission("notification", "read")
		.input(z.object({ notificationId: z.string().min(1) }))
		.query(({ ctx, input }) =>
			asBadRequest(async () => {
				const organizationId = ctx.session.activeOrganizationId;
				const [rules, forkEvents] = await Promise.all([
					listChannelRules(organizationId, input.notificationId),
					getChannelForkEvents(organizationId, input.notificationId),
				]);
				return { rules, forkEvents };
			}),
		),
	/** Rules that reach a project, for the project's notifications card. */
	forProject: withPermission("notification", "read")
		.input(z.object({ projectId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const rows = await listOrganizationRules(
				ctx.session.activeOrganizationId,
			);
			return rows
				.filter(
					({ rule }) =>
						rule.enabled &&
						(!rule.projectIds?.length ||
							rule.projectIds.includes(input.projectId)) &&
						rule.events.some((key) => notifyEvent(key)?.scope === "project"),
				)
				.map(({ rule, channelName, notificationType }) => ({
					...rule,
					channelName,
					notificationType,
				}));
		}),
	setChannelEvents: withPermission("notification", "update")
		.input(z.object({ notificationId: z.string().min(1), events: eventKeys }))
		.mutation(({ ctx, input }) =>
			asBadRequest(async () => {
				const events = await setChannelForkEvents(
					ctx.session.activeOrganizationId,
					input.notificationId,
					input.events,
				);
				await audit(ctx, {
					action: "update",
					resourceType: "notification",
					resourceId: input.notificationId,
					metadata: { events },
				});
				return events;
			}),
		),
	create: withPermission("notification", "update")
		.input(ruleFields.extend({ notificationId: z.string().min(1) }))
		.mutation(({ ctx, input }) =>
			asBadRequest(async () => {
				const { notificationId, ...fields } = input;
				const rule = await createChannelRule(
					ctx.session.activeOrganizationId,
					notificationId,
					fields,
				);
				await audit(ctx, {
					action: "create",
					resourceType: "notification",
					resourceId: rule.id,
					resourceName: rule.name,
				});
				return rule;
			}),
		),
	update: withPermission("notification", "update")
		.input(ruleFields.partial().extend({ ruleId: z.string().min(1) }))
		.mutation(({ ctx, input }) =>
			asBadRequest(async () => {
				const { ruleId, ...fields } = input;
				const rule = await updateChannelRule(
					ctx.session.activeOrganizationId,
					ruleId,
					fields,
				);
				await audit(ctx, {
					action: "update",
					resourceType: "notification",
					resourceId: rule.id,
					resourceName: rule.name,
				});
				return rule;
			}),
		),
	remove: withPermission("notification", "delete")
		.input(z.object({ ruleId: z.string().min(1) }))
		.mutation(({ ctx, input }) =>
			asBadRequest(async () => {
				const rule = await removeChannelRule(
					ctx.session.activeOrganizationId,
					input.ruleId,
				);
				await audit(ctx, {
					action: "delete",
					resourceType: "notification",
					resourceId: rule.id,
					resourceName: rule.name,
				});
				return true;
			}),
		),
	/** Sends one sample message through the channel, labelled with the rule. */
	sendTest: withPermission("notification", "update")
		.input(
			z.object({
				notificationId: z.string().min(1),
				ruleName: z.string().max(80).optional(),
				events: z.array(z.string()).max(NOTIFY_EVENTS.length).default([]),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const labels = input.events
				.map((key) => notifyEvent(key)?.label)
				.filter(Boolean);
			const sent = await sendFactsNotification(
				ctx.session.activeOrganizationId,
				{
					title: input.ruleName
						? `Test from the rule "${input.ruleName}"`
						: "Test notification",
					event: "test",
					test: true,
					notificationIds: [input.notificationId],
					facts: [
						{
							name: "Sends",
							value: labels.length ? labels.join(", ") : "No events yet",
						},
					],
				},
			);
			if (sent === 0) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "The channel did not accept the test message",
				});
			}
			return { sent };
		}),
});
