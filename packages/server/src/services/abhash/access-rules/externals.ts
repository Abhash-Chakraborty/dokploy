import { TRPCError } from "@trpc/server";
import { and, eq, inArray, isNull, lte } from "drizzle-orm";
import { db } from "../../../db";
import {
	abhashMemberExternal,
	member,
	notifications,
	user,
} from "../../../db/schema";
import { sendEmailNotification } from "../../../utils/notifications/utils";
import { getDokployUrl } from "../../admin";
import { type Fact, sendFactsNotification } from "../notify";
import { suspendUser } from "../suspension";
import { type ExternalTerms, upsertExternal } from "./invite-external";

export type { ExternalTerms };

export const REMIND_BEFORE_MS = 3 * 24 * 60 * 60_000;
export const EXTEND_DAYS = 30;

type ExternalRow = typeof abhashMemberExternal.$inferSelect;

const fail = (message: string) =>
	new TRPCError({ code: "BAD_REQUEST", message });

const memberIn = async (memberId: string, organizationId: string) => {
	const row = await db.query.member.findFirst({
		where: and(
			eq(member.id, memberId),
			eq(member.organizationId, organizationId),
		),
	});
	if (!row)
		throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });
	return row;
};

export const assertSponsor = async (
	organizationId: string,
	sponsorUserId: string | null,
) => {
	if (!sponsorUserId) return;
	const sponsor = await db.query.member.findFirst({
		where: and(
			eq(member.userId, sponsorUserId),
			eq(member.organizationId, organizationId),
		),
		columns: { id: true },
	});
	if (!sponsor) throw fail("The sponsor must be a member of this organization");
	const sponsorExternal = await db.query.abhashMemberExternal.findFirst({
		where: eq(abhashMemberExternal.memberId, sponsor.id),
		columns: { memberId: true },
	});
	if (sponsorExternal) throw fail("An external member can't be a sponsor");
};

export const setExternal = async (input: {
	memberId: string;
	organizationId: string;
	terms: ExternalTerms;
	by: string;
}) => {
	const row = await memberIn(input.memberId, input.organizationId);
	if (row.role === "owner" || row.role === "admin") {
		throw fail(
			"Owners and admins can't be external. Change their role to member first.",
		);
	}
	if (row.userId === input.terms.sponsorUserId) {
		throw fail("Pick someone else as the sponsor");
	}
	await assertSponsor(input.organizationId, input.terms.sponsorUserId);
	await upsertExternal({
		memberId: row.id,
		userId: row.userId,
		organizationId: input.organizationId,
		terms: input.terms,
		by: input.by,
	});
	return row;
};

export const makeInternal = async (
	memberId: string,
	organizationId: string,
) => {
	const row = await memberIn(memberId, organizationId);
	await db
		.delete(abhashMemberExternal)
		.where(eq(abhashMemberExternal.memberId, row.id));
	return row;
};

/** The new end date: `days` after the later of now and the current end date. */
export const extendedUntil = (
	current: Date | null,
	now = new Date(),
	days = EXTEND_DAYS,
) => {
	const base = current && current > now ? current : now;
	return new Date(base.getTime() + days * 24 * 60 * 60_000);
};

export const extendExternal = async (input: {
	memberId: string;
	organizationId: string;
	days?: number;
	now?: Date;
}) => {
	const row = await memberIn(input.memberId, input.organizationId);
	const current = await db.query.abhashMemberExternal.findFirst({
		where: eq(abhashMemberExternal.memberId, row.id),
	});
	if (!current) throw fail("This member isn't external");
	const expiresAt = extendedUntil(current.expiresAt, input.now, input.days);
	await db
		.update(abhashMemberExternal)
		.set({ expiresAt, reminded: false, endedAt: null })
		.where(eq(abhashMemberExternal.memberId, row.id));
	return { member: row, expiresAt, wasEnded: !!current.endedAt };
};

export const externalsIn = (organizationId: string) =>
	db.query.abhashMemberExternal.findMany({
		where: eq(abhashMemberExternal.organizationId, organizationId),
	});

export const externalForMember = (memberId: string) =>
	db.query.abhashMemberExternal.findFirst({
		where: eq(abhashMemberExternal.memberId, memberId),
	});

/** Which externals need a reminder and whose access ends now. */
export const dueExternals = <
	T extends Pick<ExternalRow, "expiresAt" | "reminded" | "endedAt">,
>(
	rows: T[],
	now = new Date(),
) => {
	const remind: T[] = [];
	const end: T[] = [];
	for (const row of rows) {
		if (!row.expiresAt || row.endedAt) continue;
		if (row.expiresAt <= now) end.push(row);
		else if (
			!row.reminded &&
			row.expiresAt.getTime() - now.getTime() <= REMIND_BEFORE_MS
		) {
			remind.push(row);
		}
	}
	return { remind, end };
};

const escapeHtml = (value: string) =>
	value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const formatDate = (date: Date) => date.toISOString().slice(0, 10);

const emailsOf = async (userIds: string[]) => {
	if (userIds.length === 0) return new Map<string, string>();
	const rows = await db.query.user.findMany({
		where: inArray(user.id, userIds),
		columns: { id: true, email: true },
	});
	return new Map(rows.map((r) => [r.id, r.email]));
};

const adminEmails = async (organizationId: string) => {
	const rows = await db.query.member.findMany({
		where: eq(member.organizationId, organizationId),
		columns: { role: true },
		with: { user: { columns: { email: true } } },
	});
	return rows
		.filter((r) => r.role === "owner" || r.role === "admin")
		.map((r) => r.user.email);
};

/**
 * Channels only reach whoever reads them, so the sponsor and the admins also
 * get a direct mail through the organization's first SMTP channel.
 */
const mailPeople = async (
	organizationId: string,
	to: string[],
	title: string,
	facts: Fact[],
) => {
	const recipients = [...new Set(to.filter(Boolean))];
	if (recipients.length === 0) return false;
	const channel = await db.query.notifications.findFirst({
		where: and(
			eq(notifications.organizationId, organizationId),
			eq(notifications.notificationType, "email"),
		),
		with: { email: true },
	});
	if (!channel?.email) return false;
	const html = `<h2>${escapeHtml(title)}</h2><table>${facts
		.map(
			(f) =>
				`<tr><td><b>${escapeHtml(f.name)}</b></td><td>${escapeHtml(f.value)}</td></tr>`,
		)
		.join("")}</table>`;
	await sendEmailNotification(
		{ ...channel.email, toAddresses: recipients },
		title,
		html,
	);
	return true;
};

const notifyExternal = async (row: ExternalRow, kind: "reminder" | "ended") => {
	const people = await emailsOf(
		[row.userId, row.sponsorUserId].filter((id): id is string => !!id),
	);
	const email = people.get(row.userId) ?? row.userId;
	const sponsor = row.sponsorUserId ? people.get(row.sponsorUserId) : null;
	const date = row.expiresAt ? formatDate(row.expiresAt) : "";
	const title =
		kind === "reminder"
			? `${email}'s access ends on ${date}`
			: `${email}'s access ended and they were suspended`;
	const base = await getDokployUrl().catch(() => "");
	const facts: Fact[] = [
		{ name: "External member", value: email },
		{ name: "End date", value: date },
		{ name: "Sponsor", value: sponsor ?? "None" },
		...(row.note ? [{ name: "Note", value: row.note }] : []),
		{
			name: "What to do",
			value:
				kind === "reminder"
					? "Extend their access in Members & access, or let it end."
					: "Extend their access in Members & access to let them back in.",
		},
		...(base
			? [{ name: "In Dokploy", value: `${base}/dashboard/settings/users` }]
			: []),
	];
	await sendFactsNotification(row.organizationId, {
		title,
		event: "external-access-ending",
		facts,
	}).catch(() => 0);
	await mailPeople(
		row.organizationId,
		[...(sponsor ? [sponsor] : []), ...(await adminEmails(row.organizationId))],
		title,
		facts,
	).catch((error) => console.error("[externals] reminder mail failed:", error));
};

/** Cuts access for an external member whose end date has passed. */
const endAccess = async (row: ExternalRow, now: Date) => {
	const memberships = await db.query.member.findMany({
		where: eq(member.userId, row.userId),
		columns: { id: true, role: true },
	});
	if (memberships.some((m) => m.role === "owner")) return false;
	await db
		.update(abhashMemberExternal)
		.set({ endedAt: now })
		.where(eq(abhashMemberExternal.memberId, row.memberId));
	// A suspension is instance-wide; someone who still belongs elsewhere only
	// loses this organization, which the resolver enforces through endedAt.
	const externals = await db.query.abhashMemberExternal.findMany({
		where: eq(abhashMemberExternal.userId, row.userId),
		columns: { memberId: true, endedAt: true },
	});
	const ended = new Set(
		externals
			.filter((e) => e.endedAt || e.memberId === row.memberId)
			.map((e) => e.memberId),
	);
	if (memberships.some((m) => !ended.has(m.id))) return true;
	await suspendUser({
		userId: row.userId,
		actorId: null,
		source: "manual",
		reason: `External access ended on ${formatDate(row.expiresAt ?? now)}`,
	});
	return true;
};

/** Runs hourly: reminders three days ahead, then suspension at the end date. */
export const runExternalExpiry = async (now = new Date()) => {
	const rows = await db.query.abhashMemberExternal.findMany({
		where: and(
			isNull(abhashMemberExternal.endedAt),
			lte(
				abhashMemberExternal.expiresAt,
				new Date(now.getTime() + REMIND_BEFORE_MS),
			),
		),
	});
	const { remind, end } = dueExternals(rows, now);
	let reminded = 0;
	let ended = 0;
	for (const row of remind) {
		await db
			.update(abhashMemberExternal)
			.set({ reminded: true })
			.where(eq(abhashMemberExternal.memberId, row.memberId));
		await notifyExternal(row, "reminder");
		reminded++;
	}
	for (const row of end) {
		if (!(await endAccess(row, now))) continue;
		await notifyExternal(row, "ended");
		ended++;
	}
	return { reminded, ended };
};
