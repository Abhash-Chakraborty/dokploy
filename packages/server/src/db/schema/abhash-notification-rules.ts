import { relations } from "drizzle-orm";
import { boolean, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { notifications } from "./notification";

/**
 * An extra set of events and projects for a channel that is already
 * connected, so one Discord or Slack connection can serve several purposes.
 * The channel row's own switches and projects stay its first rule.
 */
export const abhashNotificationRule = pgTable(
	"abhash_notification_rule",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		notificationId: text("notification_id")
			.notNull()
			.references(() => notifications.notificationId, { onDelete: "cascade" }),
		name: text("name").notNull(),
		events: text("events").array().notNull().default([]),
		/** Null or empty means every project. */
		projectIds: text("project_ids").array(),
		enabled: boolean("enabled").notNull().default(true),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => [index("abhash_notification_rule_channel_idx").on(t.notificationId)],
);

/**
 * The fork events a channel's own config picked. No row means the channel
 * was never edited since these existed, so it keeps the events it got before.
 */
export const abhashNotificationEvents = pgTable("abhash_notification_events", {
	notificationId: text("notification_id")
		.primaryKey()
		.references(() => notifications.notificationId, { onDelete: "cascade" }),
	events: text("events").array().notNull().default([]),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const abhashNotificationRuleRelations = relations(
	abhashNotificationRule,
	({ one }) => ({
		notification: one(notifications, {
			fields: [abhashNotificationRule.notificationId],
			references: [notifications.notificationId],
		}),
	}),
);

export type AbhashNotificationRule = typeof abhashNotificationRule.$inferSelect;
