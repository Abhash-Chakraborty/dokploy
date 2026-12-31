import { eq } from "drizzle-orm";
import { db } from "../../db";
import type {
	AuditAction,
	AuditResourceType,
	AuditStatus,
	NewAuditLog,
} from "../../db/schema";
import { auditLog, member, user } from "../../db/schema";
import {
	type AuditStreamEvent,
	emitAuditEvent,
	redactAuditValue,
} from "../../lib/audit-stream";

export type AbhashAuditEvent = {
	organizationId?: string | null;
	userId?: string | null;
	userEmail: string;
	userRole: string;
	action: AuditAction;
	resourceType: AuditResourceType;
	resourceId?: string | null;
	resourceName?: string | null;
	metadata?: Record<string, unknown> | string | null;
	requestId?: string;
	status?: AuditStatus;
	/** The procedure or endpoint behind the entry. */
	operation?: string;
	/** Where the request came from and how it was authenticated. */
	request?: Partial<AuditStreamEvent>;
};

const serializeMetadata = (
	metadata: AbhashAuditEvent["metadata"],
): string | null => {
	if (!metadata) {
		return null;
	}

	return typeof metadata === "string" ? metadata : JSON.stringify(metadata);
};

export const createAuditLog = async ({
	request,
	status = "success",
	operation,
	...event
}: AbhashAuditEvent) => {
	emitAuditEvent({
		source: "domain",
		...request,
		...event,
		ok: status === "success",
		path: operation,
		resourceId: event.resourceId ?? undefined,
		resourceName: event.resourceName ?? undefined,
		metadata: redactAuditValue(event.metadata),
	});
	const payload: NewAuditLog = {
		organizationId: event.organizationId,
		userId: event.userId,
		userEmail: event.userEmail,
		userRole: event.userRole,
		action: event.action,
		resourceType: event.resourceType,
		resourceId: event.resourceId,
		resourceName: event.resourceName,
		metadata: serializeMetadata(event.metadata),
		status,
		operation,
		ip: request?.ip,
		userAgent: request?.userAgent,
		authMethod: request?.authMethod,
		authClientId: request?.apiKeyId ?? request?.oauthClientId,
		impersonatedBy: request?.impersonatedBy,
	};

	const [entry] = await db.insert(auditLog).values(payload).returning();
	return entry;
};

/**
 * Records something that happened to a person's account (a failed sign-in, a
 * changed password) in every organization they belong to. An email nobody
 * uses is not recorded: it belongs to no organization.
 */
export const auditAccountEvent = async (
	account: { userId: string } | { email: string },
	event: Omit<
		AbhashAuditEvent,
		"organizationId" | "userId" | "userEmail" | "userRole"
	>,
) => {
	try {
		const memberships = await db
			.select({
				userId: user.id,
				email: user.email,
				role: member.role,
				organizationId: member.organizationId,
			})
			.from(user)
			.innerJoin(member, eq(member.userId, user.id))
			.where(
				"userId" in account
					? eq(user.id, account.userId)
					: eq(user.email, account.email.trim().toLowerCase()),
			);
		for (const membership of memberships) {
			await createAuditLog({
				...event,
				organizationId: membership.organizationId,
				userId: membership.userId,
				userEmail: membership.email,
				userRole: membership.role,
			});
		}
	} catch (error) {
		// The account change already happened; a missing entry must not undo it.
		console.error("[audit-log] Failed to record an account event:", error);
	}
};
