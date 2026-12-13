import {
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { organization } from "./account";
import { user } from "./user";

export type AssistantMessageRole = "user" | "assistant";

export interface AssistantToolCard {
	id: string;
	tool: string;
	input: Record<string, unknown>;
	output?: string;
	ok?: boolean;
	ms?: number;
	ui?: boolean;
}

export interface AssistantStoredAction {
	id: string;
	tool: string;
	args: Record<string, unknown>;
	summary: string;
	destructive: boolean;
	status:
		| "proposed"
		| "needs_approval"
		| "done"
		| "failed"
		| "blocked"
		| "denied";
	note?: string;
}

export interface AssistantAttachment {
	kind: "text" | "image";
	name: string;
	/** Text content, or a data URL for an image. */
	data: string;
}

export interface AssistantMessageParts {
	tools?: AssistantToolCard[];
	actions?: AssistantStoredAction[];
	attachments?: AssistantAttachment[];
	usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
	model?: string;
	durationMs?: number;
	stopped?: boolean;
	error?: string;
}

export const abhashAssistantThread = pgTable(
	"abhash_assistant_thread",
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
		title: text("title").notNull().default("New chat"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
	(t) => [
		index("abhash_assistant_thread_owner_idx").on(
			t.organizationId,
			t.userId,
			t.updatedAt,
		),
	],
);

export const abhashAssistantMessage = pgTable(
	"abhash_assistant_message",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		threadId: text("thread_id").notNull(),
		position: integer("position").notNull(),
		role: text("role").$type<AssistantMessageRole>().notNull(),
		content: text("content").notNull().default(""),
		parts: jsonb("parts").$type<AssistantMessageParts>().notNull().default({}),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => [
		index("abhash_assistant_message_thread_idx").on(t.threadId, t.position),
		// The generated name is longer than Postgres' 63 characters and was
		// cut on creation, so drizzle never matched it.
		foreignKey({
			name: "abhash_asst_msg_thread_fk",
			columns: [t.threadId],
			foreignColumns: [abhashAssistantThread.id],
		}).onDelete("cascade"),
	],
);
