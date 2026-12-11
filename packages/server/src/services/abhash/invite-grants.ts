import { TRPCError } from "@trpc/server";
import { eq, inArray } from "drizzle-orm";
import { db } from "../../db";
import { abhashRoleBinding, abhashSettings } from "../../db/schema";
import { rbacV2Enabled } from "./rbac";
import { assertBindingRole, assertScopeInOrg } from "./rbac/validate";

/**
 * Access an invitation carries: one role, granted on each scope (with
 * everything inside it) when the invitation is accepted. Kept in
 * abhash_settings under the invitation id, so no table is needed; the id is
 * also the sign-up token, which is why it never leaves the admin pages.
 */
export type InviteGrants = {
	role: string;
	scopes: { type: "project" | "environment"; id: string }[];
};

const keyOf = (invitationId: string) => `invite.grants:${invitationId}`;

export const validateInviteGrants = async (
	organizationId: string,
	grants: InviteGrants,
): Promise<void> => {
	if (!(await rbacV2Enabled())) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message:
				"Turn on per-project access (Members & access) to add access to an invitation",
		});
	}
	if (grants.scopes.length === 0) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Pick at least one project or environment",
		});
	}
	await assertBindingRole(organizationId, grants.role);
	for (const scope of grants.scopes) {
		await assertScopeInOrg(organizationId, scope.type, scope.id);
	}
};

export const saveInviteGrants = async (
	invitationId: string,
	grants: InviteGrants,
	updatedBy: string,
): Promise<void> => {
	await db
		.insert(abhashSettings)
		.values({ key: keyOf(invitationId), value: grants, updatedBy })
		.onConflictDoUpdate({
			target: abhashSettings.key,
			set: { value: grants, updatedBy, updatedAt: new Date() },
		});
};

export const inviteGrantsFor = async (
	invitationIds: string[],
): Promise<Map<string, InviteGrants>> => {
	const out = new Map<string, InviteGrants>();
	if (invitationIds.length === 0) return out;
	const rows = await db.query.abhashSettings.findMany({
		where: inArray(abhashSettings.key, invitationIds.map(keyOf)),
	});
	for (const row of rows) {
		out.set(row.key.slice(keyOf("").length), row.value as InviteGrants);
	}
	return out;
};

export const dropInviteGrants = async (invitationId: string): Promise<void> => {
	await db
		.delete(abhashSettings)
		.where(eq(abhashSettings.key, keyOf(invitationId)));
};

/**
 * Turns an accepted invitation's grants into role bindings for the new
 * member. Scopes deleted since the invitation was sent are skipped.
 */
export const applyInviteGrants = async (input: {
	invitationId: string;
	organizationId: string;
	userId: string;
	inviterId?: string | null;
}): Promise<number> => {
	const grants = (await inviteGrantsFor([input.invitationId])).get(
		input.invitationId,
	);
	if (!grants) return 0;
	let applied = 0;
	for (const scope of grants.scopes) {
		try {
			await assertScopeInOrg(input.organizationId, scope.type, scope.id);
		} catch {
			continue;
		}
		const rows = await db
			.insert(abhashRoleBinding)
			.values({
				organizationId: input.organizationId,
				subjectType: "user",
				subjectId: input.userId,
				role: grants.role,
				scopeType: scope.type,
				scopeId: scope.id,
				inherit: true,
				source: "manual",
				createdBy: input.inviterId ?? null,
			})
			.onConflictDoNothing()
			.returning({ id: abhashRoleBinding.id });
		applied += rows.length;
	}
	await dropInviteGrants(input.invitationId);
	return applied;
};
