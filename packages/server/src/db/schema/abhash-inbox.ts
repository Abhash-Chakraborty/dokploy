import { index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { organization } from "./account";
import { user } from "./user";

export type InboxSeverity = "info" | "warning" | "critical";

export type InboxFact = { name: string; value: string };

/**
 * What the bell in the sidebar shows: one row per person per event, so
 * reading or clearing it is personal. Channels (mail, Slack, ...) are sent
 * separately; this works without any channel set up.
 */
export const abhashInbox = pgTable(
	"abhash_inbox",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		event: text("event").notNull(),
		title: text("title").notNull(),
		facts: jsonb("facts").$type<InboxFact[]>().notNull().default([]),
		severity: text("severity").$type<InboxSeverity>().notNull(),
		link: text("link"),
		// The record the item is about, e.g. a DevOps request the bell can answer in place.
		ref: text("ref"),
		readAt: timestamp("read_at"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => [
		index("abhash_inbox_user_idx").on(t.userId, t.organizationId, t.createdAt),
	],
);
