import { randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, ne, notExists, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db } from "../../db";
import {
	invitation,
	member,
	organization,
	passkey,
	session,
	twoFactor,
	user,
	verification,
} from "../../db/schema";
import { deleteUserAccountData } from "../account-deletion";
import { transferGitProvidersToOrganizationOwner } from "../git-provider";

export const PASSWORD_RESET_LINK_TTL_MS = 24 * 60 * 60 * 1000;

export const otherMemberships = async (
	userId: string,
	organizationId: string,
) =>
	db.query.member.findMany({
		where: and(
			eq(member.userId, userId),
			ne(member.organizationId, organizationId),
		),
		columns: { organizationId: true },
	});

/**
 * An admin of one organization must not take over an account that also
 * belongs to another one, so sign-in resets stop there.
 */
export const assertAccountOnlyHere = async (
	userId: string,
	organizationId: string,
) => {
	if ((await otherMemberships(userId, organizationId)).length > 0) {
		throw new TRPCError({
			code: "FORBIDDEN",
			message:
				"They also belong to another organization, so only they can change how they sign in",
		});
	}
};

export const signOutEverywhere = async (userId: string) => {
	const removed = await db
		.delete(session)
		.where(eq(session.userId, userId))
		.returning({ id: session.id });
	return removed.length;
};

/**
 * Removes the authenticator app and its backup codes (and passkeys when asked),
 * then signs them out. Where two-factor is required they set it up again at
 * their next sign-in.
 */
export const resetSecondFactors = async (
	userId: string,
	options: { passkeys: boolean },
) =>
	db.transaction(async (tx) => {
		const totp = await tx
			.delete(twoFactor)
			.where(eq(twoFactor.userId, userId))
			.returning({ id: twoFactor.id });
		const keys = options.passkeys
			? await tx
					.delete(passkey)
					.where(eq(passkey.userId, userId))
					.returning({ id: passkey.id })
			: [];
		await tx
			.update(user)
			.set({ twoFactorEnabled: false })
			.where(eq(user.id, userId));
		await tx.delete(session).where(eq(session.userId, userId));
		return { authenticator: totp.length > 0, passkeys: keys.length };
	});

/** The same token better-auth's own reset email carries, for /reset-password. */
export const createPasswordResetToken = async (userId: string) => {
	const token = randomBytes(24).toString("base64url");
	const expiresAt = new Date(Date.now() + PASSWORD_RESET_LINK_TTL_MS);
	await db.insert(verification).values({
		id: nanoid(),
		identifier: `reset-password:${token}`,
		value: userId,
		expiresAt,
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	return { token, expiresAt };
};

/**
 * An account left behind with no organization, e.g. after its member was
 * removed. Found through a pending invitation of this organization, which is
 * the only way an admin here has a say over it.
 */
export const findLeftoverAccount = async (input: {
	invitationId: string;
	organizationId: string;
}) => {
	const invite = await db.query.invitation.findFirst({
		where: and(
			eq(invitation.id, input.invitationId),
			eq(invitation.organizationId, input.organizationId),
			eq(invitation.status, "pending"),
		),
		columns: { email: true },
	});
	if (!invite) {
		throw new TRPCError({ code: "NOT_FOUND", message: "Invitation not found" });
	}
	const account = await db.query.user.findFirst({
		where: eq(user.email, invite.email),
		columns: { id: true, email: true },
	});
	if (!account) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "There is no old account for this email",
		});
	}
	const anyMembership = await db.query.member.findFirst({
		where: eq(member.userId, account.id),
		columns: { id: true },
	});
	if (anyMembership) {
		throw new TRPCError({
			code: "FORBIDDEN",
			message:
				"This account still belongs to an organization, so it can't be changed from here",
		});
	}
	return account;
};

/** Deletes an account that belongs to no organization, keeping its invitations. */
export const deleteAccountWithoutOrganization = async (userId: string) => {
	const anyMembership = await db.query.member.findFirst({
		where: eq(member.userId, userId),
		columns: { id: true },
	});
	if (anyMembership) {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: "This account still belongs to an organization",
		});
	}
	return deleteUserAccountData(userId, { keepInvitations: true });
};

const ORPHAN_GRACE_MS = 60 * 60 * 1000;

/**
 * Repairs what removals before v0.64.1 left behind: accounts in no
 * organization (whose re-invite asked for an old password and two-factor),
 * plus grants, team seats and git providers of people no longer in the
 * organization they point at. Safe to run on every start.
 */
export const repairRemovedMembers = async () => {
	const strayBindings = await db.execute<{ id: string }>(sql`
		DELETE FROM abhash_role_binding b
		WHERE b.subject_type = 'user'
		  AND NOT EXISTS (
			SELECT 1 FROM member m
			WHERE m.user_id = b.subject_id AND m.organization_id = b.organization_id
		  )
		RETURNING b.id`);
	const straySeats = await db.execute<{ id: string }>(sql`
		DELETE FROM abhash_team_member tm
		USING abhash_team t
		WHERE t.id = tm.team_id
		  AND NOT EXISTS (
			SELECT 1 FROM member m
			WHERE m.user_id = tm.user_id AND m.organization_id = t.organization_id
		  )
		RETURNING tm.team_id`);
	const strayProviders = await db.execute<{
		userId: string;
		organizationId: string;
	}>(sql`
		SELECT DISTINCT g."userId" AS "userId", g."organizationId" AS "organizationId"
		FROM git_provider g
		WHERE NOT EXISTS (
			SELECT 1 FROM member m
			WHERE m.user_id = g."userId" AND m.organization_id = g."organizationId"
		)`);
	for (const row of strayProviders) {
		await transferGitProvidersToOrganizationOwner(
			row.userId,
			row.organizationId,
		);
	}

	const cutoff = new Date(Date.now() - ORPHAN_GRACE_MS);
	const orphans = await db
		.select({ id: user.id })
		.from(user)
		.where(
			and(
				sql`coalesce(${user.createdAt}, 'epoch'::timestamp) < ${cutoff.toISOString()}::timestamp`,
				notExists(
					db
						.select({ one: sql`1` })
						.from(member)
						.where(eq(member.userId, user.id)),
				),
				notExists(
					db
						.select({ one: sql`1` })
						.from(organization)
						.where(eq(organization.ownerId, user.id)),
				),
			),
		);
	let accountsDeleted = 0;
	for (const orphan of orphans) {
		await deleteUserAccountData(orphan.id, { keepInvitations: true })
			.then(() => {
				accountsDeleted++;
			})
			.catch((error) =>
				console.error("Deleting an account with no organization failed", error),
			);
	}
	return {
		accountsDeleted,
		grantsRemoved: strayBindings.length,
		teamSeatsRemoved: straySeats.length,
		gitProvidersMoved: strayProviders.length,
	};
};
