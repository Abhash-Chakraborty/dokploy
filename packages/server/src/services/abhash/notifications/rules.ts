import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "../../../db";
import {
	type AbhashNotificationRule,
	abhashNotificationEvents,
	abhashNotificationRule,
	notifications,
} from "../../../db/schema";
import {
	FORK_EVENT_KEYS,
	legacyForkEvents,
	type NotifyEventKey,
	notifyEvent,
} from "./catalog";

export { channelHearsEvent, ruleReaches } from "./match";

/** The rules and fork-event picks of the given channels, keyed by channel. */
export const loadChannelChoices = async (notificationIds: string[]) => {
	if (notificationIds.length === 0) {
		return {
			rules: new Map<string, AbhashNotificationRule[]>(),
			picked: new Map<string, string[]>(),
		};
	}
	const [rules, picked] = await Promise.all([
		db.query.abhashNotificationRule.findMany({
			where: inArray(abhashNotificationRule.notificationId, notificationIds),
		}),
		db.query.abhashNotificationEvents.findMany({
			where: inArray(abhashNotificationEvents.notificationId, notificationIds),
		}),
	]);
	const byChannel = new Map<string, AbhashNotificationRule[]>();
	for (const rule of rules) {
		byChannel.set(rule.notificationId, [
			...(byChannel.get(rule.notificationId) ?? []),
			rule,
		]);
	}
	return {
		rules: byChannel,
		picked: new Map(picked.map((row) => [row.notificationId, row.events])),
	};
};

const channelInOrg = async (notificationId: string, organizationId: string) => {
	const channel = await db.query.notifications.findFirst({
		where: and(
			eq(notifications.notificationId, notificationId),
			eq(notifications.organizationId, organizationId),
		),
	});
	if (!channel) throw new Error("Notification channel not found");
	return channel;
};

const cleanEvents = (events: string[]) =>
	[...new Set(events)].filter((key) => notifyEvent(key) !== undefined);

export const listChannelRules = async (
	organizationId: string,
	notificationId: string,
) => {
	await channelInOrg(notificationId, organizationId);
	return db.query.abhashNotificationRule.findMany({
		where: eq(abhashNotificationRule.notificationId, notificationId),
		orderBy: asc(abhashNotificationRule.createdAt),
	});
};

export const listOrganizationRules = (organizationId: string) =>
	db
		.select({
			rule: abhashNotificationRule,
			channelName: notifications.name,
			notificationType: notifications.notificationType,
		})
		.from(abhashNotificationRule)
		.innerJoin(
			notifications,
			eq(notifications.notificationId, abhashNotificationRule.notificationId),
		)
		.where(eq(notifications.organizationId, organizationId))
		.orderBy(asc(abhashNotificationRule.createdAt));

export type RuleInput = {
	name: string;
	events: string[];
	projectIds: string[] | null;
	enabled?: boolean;
};

export const createChannelRule = async (
	organizationId: string,
	notificationId: string,
	input: RuleInput,
) => {
	await channelInOrg(notificationId, organizationId);
	const [row] = await db
		.insert(abhashNotificationRule)
		.values({
			notificationId,
			name: input.name,
			events: cleanEvents(input.events),
			projectIds: input.projectIds?.length ? input.projectIds : null,
			enabled: input.enabled ?? true,
		})
		.returning();
	return row as AbhashNotificationRule;
};

const ruleInOrg = async (organizationId: string, ruleId: string) => {
	const rule = await db.query.abhashNotificationRule.findFirst({
		where: eq(abhashNotificationRule.id, ruleId),
		with: { notification: { columns: { organizationId: true } } },
	});
	if (!rule || rule.notification.organizationId !== organizationId) {
		throw new Error("Rule not found");
	}
	return rule;
};

export const updateChannelRule = async (
	organizationId: string,
	ruleId: string,
	input: Partial<RuleInput>,
) => {
	await ruleInOrg(organizationId, ruleId);
	const [row] = await db
		.update(abhashNotificationRule)
		.set({
			...(input.name !== undefined ? { name: input.name } : {}),
			...(input.events !== undefined
				? { events: cleanEvents(input.events) }
				: {}),
			...(input.projectIds !== undefined
				? { projectIds: input.projectIds?.length ? input.projectIds : null }
				: {}),
			...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
		})
		.where(eq(abhashNotificationRule.id, ruleId))
		.returning();
	return row as AbhashNotificationRule;
};

export const removeChannelRule = async (
	organizationId: string,
	ruleId: string,
) => {
	const rule = await ruleInOrg(organizationId, ruleId);
	await db
		.delete(abhashNotificationRule)
		.where(eq(abhashNotificationRule.id, ruleId));
	return rule;
};

/** The fork events a channel's own config sends, with what it gets by default. */
export const getChannelForkEvents = async (
	organizationId: string,
	notificationId: string,
) => {
	const channel = await channelInOrg(notificationId, organizationId);
	const row = await db.query.abhashNotificationEvents.findFirst({
		where: eq(abhashNotificationEvents.notificationId, notificationId),
	});
	return {
		events: row?.events ?? legacyForkEvents(channel),
		picked: row !== undefined,
	};
};

export const setChannelForkEvents = async (
	organizationId: string,
	notificationId: string,
	events: string[],
) => {
	await channelInOrg(notificationId, organizationId);
	const keys = cleanEvents(events).filter((key) =>
		(FORK_EVENT_KEYS as string[]).includes(key),
	);
	await db
		.insert(abhashNotificationEvents)
		.values({ notificationId, events: keys })
		.onConflictDoUpdate({
			target: abhashNotificationEvents.notificationId,
			set: { events: keys, updatedAt: new Date() },
		});
	return keys as NotifyEventKey[];
};
