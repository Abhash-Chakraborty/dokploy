import { db } from "../../db";
import type {
	AuditAction,
	AuditResourceType,
	NewAuditLog,
} from "../../db/schema";
import { auditLog } from "../../db/schema";
import { emitAuditEvent, redactAuditValue } from "../../lib/audit-stream";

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
};

const serializeMetadata = (
	metadata: AbhashAuditEvent["metadata"],
): string | null => {
	if (!metadata) {
		return null;
	}

	return typeof metadata === "string" ? metadata : JSON.stringify(metadata);
};

export const createAuditLog = async (event: AbhashAuditEvent) => {
	emitAuditEvent({
		source: "domain",
		...event,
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
	};

	const [entry] = await db.insert(auditLog).values(payload).returning();
	return entry;
};
