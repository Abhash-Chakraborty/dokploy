import { eq, inArray } from "drizzle-orm";
import { db } from "../../../db";
import { abhashMemberExternal, abhashSettings } from "../../../db/schema";

export type ExternalTerms = {
	expiresAt: Date | null;
	sponsorUserId: string | null;
	note: string | null;
};

type StoredTerms = {
	expiresAt: string | null;
	sponsorUserId: string | null;
	note: string | null;
};

const inviteKey = (invitationId: string) => `invite.external:${invitationId}`;

export const saveInviteExternal = async (
	invitationId: string,
	terms: ExternalTerms,
	updatedBy: string,
): Promise<void> => {
	const value: StoredTerms = {
		expiresAt: terms.expiresAt?.toISOString() ?? null,
		sponsorUserId: terms.sponsorUserId,
		note: terms.note,
	};
	await db
		.insert(abhashSettings)
		.values({ key: inviteKey(invitationId), value, updatedBy })
		.onConflictDoUpdate({
			target: abhashSettings.key,
			set: { value, updatedBy, updatedAt: new Date() },
		});
};

const parseTerms = (value: unknown): ExternalTerms => {
	const stored = value as StoredTerms;
	return {
		expiresAt: stored.expiresAt ? new Date(stored.expiresAt) : null,
		sponsorUserId: stored.sponsorUserId ?? null,
		note: stored.note ?? null,
	};
};

export const inviteExternalsFor = async (
	invitationIds: string[],
): Promise<Map<string, ExternalTerms>> => {
	const out = new Map<string, ExternalTerms>();
	if (invitationIds.length === 0) return out;
	const rows = await db.query.abhashSettings.findMany({
		where: inArray(abhashSettings.key, invitationIds.map(inviteKey)),
	});
	for (const row of rows) {
		out.set(row.key.slice(inviteKey("").length), parseTerms(row.value));
	}
	return out;
};

export const inviteExternalFor = async (
	invitationId: string,
): Promise<ExternalTerms | null> =>
	(await inviteExternalsFor([invitationId])).get(invitationId) ?? null;

export const dropInviteExternal = async (invitationId: string) => {
	await db
		.delete(abhashSettings)
		.where(eq(abhashSettings.key, inviteKey(invitationId)));
};

export const upsertExternal = async (input: {
	memberId: string;
	userId: string;
	organizationId: string;
	terms: ExternalTerms;
	by: string | null;
}) => {
	const set = {
		expiresAt: input.terms.expiresAt,
		sponsorUserId: input.terms.sponsorUserId,
		note: input.terms.note,
		reminded: false,
		endedAt: null,
	};
	await db
		.insert(abhashMemberExternal)
		.values({
			memberId: input.memberId,
			userId: input.userId,
			organizationId: input.organizationId,
			createdBy: input.by,
			...set,
		})
		.onConflictDoUpdate({ target: abhashMemberExternal.memberId, set });
};

/** Carries an accepted invitation's external terms over to the new member. */
export const applyInviteExternal = async (input: {
	invitationId: string;
	memberId: string;
	userId: string;
	organizationId: string;
	inviterId?: string | null;
}): Promise<boolean> => {
	const terms = await inviteExternalFor(input.invitationId);
	if (!terms) return false;
	await upsertExternal({ ...input, terms, by: input.inviterId ?? null });
	await dropInviteExternal(input.invitationId);
	return true;
};
