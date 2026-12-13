import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { db } from "../../db";
import { member, organization } from "../../db/schema";

export const OWNER_ACCESS_FIXED =
	"The owner's access is fixed. Transfer ownership first to change it.";
export const OWN_ACCESS_FIXED =
	"You can't change your own access. Ask the owner or another admin.";

/**
 * The people who own an organization: members with the owner role and the
 * organization's recorded owner, which only differ mid-transfer.
 */
export const orgOwnerIds = async (organizationId: string) => {
	const [owners, org] = await Promise.all([
		db.query.member.findMany({
			where: and(
				eq(member.organizationId, organizationId),
				eq(member.role, "owner"),
			),
			columns: { userId: true },
		}),
		db.query.organization.findFirst({
			where: eq(organization.id, organizationId),
			columns: { ownerId: true },
		}),
	]);
	const ids = new Set(owners.map((o) => o.userId));
	if (org?.ownerId) ids.add(org.ownerId);
	return ids;
};

const forbidden = (message: string) =>
	new TRPCError({ code: "FORBIDDEN", message });

/**
 * A person's own grants and the owner's grants are never edited through the
 * access dialogs. The owner reaches everything through their organization
 * role anyway; a grant here could only be taken away, never add anything.
 */
export const assertGrantChangeAllowed = (
	subject: { subjectType: "user" | "team"; subjectId: string },
	actorId: string,
	ownerIds: Set<string>,
) => {
	if (subject.subjectType !== "user") return;
	if (ownerIds.has(subject.subjectId)) throw forbidden(OWNER_ACCESS_FIXED);
	if (subject.subjectId === actorId) throw forbidden(OWN_ACCESS_FIXED);
};

/**
 * Editing a team's members must not take the owner or the person editing out
 * of it. Adding them is fine.
 */
export const assertTeamChangeAllowed = (
	before: string[],
	after: string[],
	actorId: string,
	ownerIds: Set<string>,
) => {
	const kept = new Set(after);
	for (const userId of before) {
		if (kept.has(userId)) continue;
		if (ownerIds.has(userId)) {
			throw forbidden("The owner can't be removed from a team.");
		}
		if (userId === actorId) {
			throw forbidden(
				"You can't remove yourself from a team. Ask the owner or another admin.",
			);
		}
	}
};

/** The legacy permission editor: same rule for owners and for yourself. */
export const assertMemberPermissionsEditable = (
	target: { userId: string; role: string },
	actorId: string,
	ownerIds: Set<string>,
) => {
	if (target.role === "owner" || ownerIds.has(target.userId)) {
		throw forbidden(OWNER_ACCESS_FIXED);
	}
	if (target.userId === actorId) throw forbidden(OWN_ACCESS_FIXED);
};
