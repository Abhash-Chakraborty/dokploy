import { and, count, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import { db } from "../../../db";
import {
	abhashInbox,
	type InboxFact,
	type InboxSeverity,
	member,
} from "../../../db/schema";
import { notifyEvent } from "../notifications/catalog";
import { findMemberWithAccess } from "../rbac/resolver";

/**
 * Who an item goes to. Owners and admins see organization-wide events;
 * project events also reach the members who can open one of the projects.
 */
export type InboxAudience =
	| { owner: true }
	| { admins: true }
	| { projectIds: string[] }
	| { userIds: string[] };

export type InboxItem = {
	event: string;
	title: string;
	facts?: InboxFact[];
	severity?: InboxSeverity;
	link?: string | null;
	ref?: string | null;
};

const KEEP_DAYS = 30;
// Alerts such as "CPU high" can fire every few minutes; one unread copy is enough.
const REPEAT_WINDOW_MS = 60 * 60 * 1000;
const LIST_LIMIT = 50;

const membersOf = (organizationId: string) =>
	db.query.member.findMany({
		where: eq(member.organizationId, organizationId),
		columns: { userId: true, role: true },
	});

export const inboxRecipients = async (
	organizationId: string,
	audience: InboxAudience,
): Promise<string[]> => {
	if ("userIds" in audience) return [...new Set(audience.userIds)];
	const members = await membersOf(organizationId);
	if ("owner" in audience) {
		return members.filter((m) => m.role === "owner").map((m) => m.userId);
	}
	const privileged = members
		.filter((m) => m.role === "owner" || m.role === "admin")
		.map((m) => m.userId);
	if ("admins" in audience || audience.projectIds.length === 0) {
		return privileged;
	}
	const wanted = new Set(audience.projectIds);
	const reach = await Promise.all(
		members
			.filter((m) => m.role !== "owner" && m.role !== "admin")
			.map(async (m) => {
				const row = await findMemberWithAccess(m.userId, organizationId).catch(
					() => null,
				);
				const projects: string[] =
					(row as { accessedProjects?: string[] } | null)?.accessedProjects ??
					[];
				return projects.some((id) => wanted.has(id)) ? m.userId : null;
			}),
	);
	return [...privileged, ...reach.filter((id): id is string => id !== null)];
};

/**
 * Puts an item in the inbox of everyone in the audience. Never throws: a
 * notification must not fail the deploy, backup or request that caused it.
 */
export const pushInbox = async (
	organizationId: string,
	audience: InboxAudience,
	item: InboxItem,
): Promise<number> => {
	try {
		const everyone = await inboxRecipients(organizationId, audience);
		if (everyone.length === 0) return 0;
		const repeats = item.ref
			? []
			: await db.query.abhashInbox.findMany({
					where: and(
						eq(abhashInbox.organizationId, organizationId),
						eq(abhashInbox.event, item.event),
						eq(abhashInbox.title, item.title),
						isNull(abhashInbox.readAt),
						inArray(abhashInbox.userId, everyone),
						gt(abhashInbox.createdAt, new Date(Date.now() - REPEAT_WINDOW_MS)),
					),
					columns: { userId: true },
				});
		const already = new Set(repeats.map((r) => r.userId));
		const userIds = everyone.filter((id) => !already.has(id));
		if (userIds.length === 0) return 0;
		await db.insert(abhashInbox).values(
			userIds.map((userId) => ({
				organizationId,
				userId,
				event: item.event,
				title: item.title,
				facts: item.facts ?? [],
				severity: item.severity ?? "info",
				link: item.link ?? null,
				ref: item.ref ?? null,
			})),
		);
		return userIds.length;
	} catch (error) {
		console.error(`[inbox] ${item.event} could not be stored`, error);
		return 0;
	}
};

const mine = (organizationId: string, userId: string) =>
	and(
		eq(abhashInbox.organizationId, organizationId),
		eq(abhashInbox.userId, userId),
	);

export const listInbox = async (organizationId: string, userId: string) => {
	const [items, [unread]] = await Promise.all([
		db.query.abhashInbox.findMany({
			where: mine(organizationId, userId),
			orderBy: [desc(abhashInbox.createdAt)],
			limit: LIST_LIMIT,
		}),
		db
			.select({ n: count() })
			.from(abhashInbox)
			.where(and(mine(organizationId, userId), isNull(abhashInbox.readAt))),
	]);
	return { items, unread: unread?.n ?? 0 };
};

/** Marks the given items read, or all of them when no ids are given. */
export const markInboxRead = async (
	organizationId: string,
	userId: string,
	ids?: string[],
) => {
	await db
		.update(abhashInbox)
		.set({ readAt: new Date() })
		.where(
			and(
				mine(organizationId, userId),
				isNull(abhashInbox.readAt),
				...(ids?.length ? [inArray(abhashInbox.id, ids)] : []),
			),
		);
};

export const clearInbox = async (organizationId: string, userId: string) => {
	await db.delete(abhashInbox).where(mine(organizationId, userId));
};

/** Marks an item read for everyone once it has been dealt with, e.g. a request someone decided. */
export const settleInboxRef = async (organizationId: string, ref: string) => {
	await db
		.update(abhashInbox)
		.set({ readAt: new Date() })
		.where(
			and(
				eq(abhashInbox.organizationId, organizationId),
				eq(abhashInbox.ref, ref),
				isNull(abhashInbox.readAt),
			),
		);
};

export const pruneInbox = async () => {
	await db
		.delete(abhashInbox)
		.where(
			lt(
				abhashInbox.createdAt,
				new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000),
			),
		);
};

/**
 * The inbox half of a catalog event: stored only for events the catalog
 * marks for the inbox, for the audience it names.
 */
export const inboxForEvent = async (
	organizationId: string,
	event: string,
	message: {
		title: string;
		facts?: InboxFact[];
		projectIds?: string[];
		/** A page more specific than the catalog one, e.g. the failed build. */
		link?: string | null;
	},
): Promise<number> => {
	const target = notifyEvent(event)?.inbox;
	if (!target) return 0;
	return pushInbox(
		organizationId,
		target.audience === "project"
			? { projectIds: message.projectIds ?? [] }
			: { admins: true },
		{
			event,
			title: message.title,
			facts: message.facts,
			severity: target.severity,
			link: localPath(message.link) ?? target.link,
		},
	);
};

/** Dashboard links are stored as paths, so they work behind any domain. */
const localPath = (link?: string | null) => {
	if (!link) return null;
	if (link.startsWith("/")) return link;
	try {
		const url = new URL(link);
		return `${url.pathname}${url.search}`;
	} catch {
		return null;
	}
};

/** Fire and forget, for senders that must not wait on or fail because of the inbox. */
export const queueInbox = (
	organizationId: string,
	event: string,
	message: Parameters<typeof inboxForEvent>[2],
) => {
	void inboxForEvent(organizationId, event, message);
};

/** Dokploy-wide events, such as its own backup, go to every organization admin. */
export const queueInboxEverywhere = (
	event: string,
	message: Parameters<typeof inboxForEvent>[2],
) => {
	void db.query.organization
		.findMany({ columns: { id: true } })
		.then((orgs) => {
			for (const org of orgs) queueInbox(org.id, event, message);
		})
		.catch(() => undefined);
};
