import {
	and,
	asc,
	desc,
	eq,
	exists,
	gte,
	ilike,
	max,
	or,
	sql,
} from "drizzle-orm";
import { db } from "../../../db";
import {
	type AssistantMessageParts,
	type AssistantMessageRole,
	type AssistantStoredAction,
	abhashAssistantMessage,
	abhashAssistantThread,
} from "../../../db/schema";

export type AssistantThread = typeof abhashAssistantThread.$inferSelect;
export type AssistantMessage = typeof abhashAssistantMessage.$inferSelect;

type Owner = { organizationId: string; userId: string };

const TITLE_MAX = 60;

/** A chat's first title: the opening line of the first message, cut short. */
export const titleFrom = (text: string) => {
	const line =
		text
			.replace(/@\[([^\]]+)\]\([a-z]+:[^)]+\)/g, "$1")
			.split("\n")
			.map((part) => part.trim())
			.find(Boolean) ?? "";
	if (!line) return "New chat";
	return line.length > TITLE_MAX
		? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…`
		: line;
};

/**
 * Editing a message rewrites history from that point: the edited message and
 * everything after it go, and the new text is sent as the next message.
 * Only a person's own messages can be edited.
 */
export const splitForEdit = <
	T extends { id: string; role: string; position: number },
>(
	messages: T[],
	messageId: string,
) => {
	const sorted = [...messages].sort((a, b) => a.position - b.position);
	const index = sorted.findIndex((message) => message.id === messageId);
	if (index === -1) throw new Error("That message isn't in this chat");
	if (sorted[index]?.role !== "user") {
		throw new Error("Only your own messages can be edited");
	}
	return { keep: sorted.slice(0, index), drop: sorted.slice(index) };
};

/** The last answer and the question it answered, for "regenerate". */
export const splitForRegenerate = <
	T extends { id: string; role: string; position: number },
>(
	messages: T[],
) => {
	const sorted = [...messages].sort((a, b) => a.position - b.position);
	let last = sorted.length - 1;
	while (last >= 0 && sorted[last]?.role !== "user") last -= 1;
	if (last < 0) throw new Error("There's nothing to answer again");
	return { question: sorted[last] as T, drop: sorted.slice(last + 1) };
};

const ownThread = (owner: Owner, id: string) =>
	and(
		eq(abhashAssistantThread.id, id),
		eq(abhashAssistantThread.organizationId, owner.organizationId),
		eq(abhashAssistantThread.userId, owner.userId),
	);

export const listThreads = async (owner: Owner, search?: string) => {
	const term = search?.trim() ? `%${search.trim()}%` : null;
	return db
		.select({
			id: abhashAssistantThread.id,
			title: abhashAssistantThread.title,
			updatedAt: abhashAssistantThread.updatedAt,
		})
		.from(abhashAssistantThread)
		.where(
			and(
				eq(abhashAssistantThread.organizationId, owner.organizationId),
				eq(abhashAssistantThread.userId, owner.userId),
				term
					? or(
							ilike(abhashAssistantThread.title, term),
							exists(
								db
									.select({ one: sql`1` })
									.from(abhashAssistantMessage)
									.where(
										and(
											eq(
												abhashAssistantMessage.threadId,
												abhashAssistantThread.id,
											),
											ilike(abhashAssistantMessage.content, term),
										),
									),
							),
						)
					: undefined,
			),
		)
		.orderBy(desc(abhashAssistantThread.updatedAt))
		.limit(200);
};

export const getThread = async (owner: Owner, id: string) => {
	const thread = await db.query.abhashAssistantThread.findFirst({
		where: ownThread(owner, id),
	});
	if (!thread) return null;
	const messages = await db
		.select()
		.from(abhashAssistantMessage)
		.where(eq(abhashAssistantMessage.threadId, id))
		.orderBy(asc(abhashAssistantMessage.position));
	return { ...thread, messages };
};

export const createThread = async (owner: Owner, title?: string) => {
	const [row] = await db
		.insert(abhashAssistantThread)
		.values({ ...owner, title: title ? titleFrom(title) : "New chat" })
		.returning();
	if (!row) throw new Error("Could not start a chat");
	return row;
};

export const renameThread = async (owner: Owner, id: string, title: string) => {
	const [row] = await db
		.update(abhashAssistantThread)
		.set({ title: title.trim().slice(0, 120) || "New chat" })
		.where(ownThread(owner, id))
		.returning();
	return row ?? null;
};

export const deleteThread = async (owner: Owner, id: string) => {
	const rows = await db
		.delete(abhashAssistantThread)
		.where(ownThread(owner, id))
		.returning({ id: abhashAssistantThread.id });
	return rows.length > 0;
};

export const appendMessage = async (
	threadId: string,
	role: AssistantMessageRole,
	content: string,
	parts: AssistantMessageParts = {},
) => {
	const [top] = await db
		.select({ value: max(abhashAssistantMessage.position) })
		.from(abhashAssistantMessage)
		.where(eq(abhashAssistantMessage.threadId, threadId));
	const [row] = await db
		.insert(abhashAssistantMessage)
		.values({
			threadId,
			role,
			content,
			parts,
			position: (top?.value ?? -1) + 1,
		})
		.returning();
	await db
		.update(abhashAssistantThread)
		.set({ updatedAt: new Date() })
		.where(eq(abhashAssistantThread.id, threadId));
	if (!row) throw new Error("Could not save the message");
	return row;
};

export const updateMessage = async (
	id: string,
	patch: { content?: string; parts?: AssistantMessageParts },
) => {
	const [row] = await db
		.update(abhashAssistantMessage)
		.set(patch)
		.where(eq(abhashAssistantMessage.id, id))
		.returning();
	return row ?? null;
};

/** Removes a message and everything after it in its chat. */
export const truncateFrom = (threadId: string, position: number) =>
	db
		.delete(abhashAssistantMessage)
		.where(
			and(
				eq(abhashAssistantMessage.threadId, threadId),
				gte(abhashAssistantMessage.position, position),
			),
		);

/** Marks one waiting step as decided; a step that already ran or was denied can't be claimed again. */
export const claimFrom = (
	actions: AssistantStoredAction[],
	actionId: string,
	next: "done" | "denied",
) => {
	const action = actions.find((entry) => entry.id === actionId);
	if (!action) throw new Error("That step isn't in this message");
	if (action.status !== "proposed" && action.status !== "needs_approval") {
		throw new Error(`This step is already ${action.status}`);
	}
	return {
		action,
		actions: actions.map((entry) =>
			entry.id === actionId ? { ...entry, status: next } : entry,
		),
	};
};

/**
 * Claims a waiting action once: the stored arguments are what runs, never
 * anything the browser sends back, and a second click finds it settled.
 */
export const claimAction = async (
	owner: Owner,
	messageId: string,
	actionId: string,
	next: "done" | "denied",
): Promise<{ action: AssistantStoredAction; threadId: string }> => {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.select({ message: abhashAssistantMessage })
			.from(abhashAssistantMessage)
			.innerJoin(
				abhashAssistantThread,
				eq(abhashAssistantThread.id, abhashAssistantMessage.threadId),
			)
			.where(
				and(
					eq(abhashAssistantMessage.id, messageId),
					eq(abhashAssistantThread.organizationId, owner.organizationId),
					eq(abhashAssistantThread.userId, owner.userId),
				),
			)
			.for("update", { of: abhashAssistantMessage });
		if (!row) throw new Error("That message isn't in your chats");
		const { action, actions } = claimFrom(
			row.message.parts.actions ?? [],
			actionId,
			next,
		);
		await tx
			.update(abhashAssistantMessage)
			.set({ parts: { ...row.message.parts, actions } })
			.where(eq(abhashAssistantMessage.id, messageId));
		return { action, threadId: row.message.threadId };
	});
};

/** Records how a claimed action ended. */
export const settleAction = async (
	messageId: string,
	actionId: string,
	patch: Partial<AssistantStoredAction>,
) => {
	const row = await db.query.abhashAssistantMessage.findFirst({
		where: eq(abhashAssistantMessage.id, messageId),
	});
	if (!row) return;
	await db
		.update(abhashAssistantMessage)
		.set({
			parts: {
				...row.parts,
				actions: (row.parts.actions ?? []).map((entry) =>
					entry.id === actionId ? { ...entry, ...patch } : entry,
				),
			},
		})
		.where(eq(abhashAssistantMessage.id, messageId));
};
