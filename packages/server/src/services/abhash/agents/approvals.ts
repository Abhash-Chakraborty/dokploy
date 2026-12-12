import { and, desc, eq, lt } from "drizzle-orm";
import { db } from "../../../db";
import { abhashApproval } from "../../../db/schema";
import { createAuditLog } from "../audit-log";
import { assertJobsEnabled, enqueueJob } from "../jobs/queue";
import { getJobDefinition } from "../jobs/registry";
import { emitEvent } from "../webhooks";
import type { Actor } from "./actor";
import { getKeyPolicy } from "./policy";

export const APPROVAL_TTL_MS = 24 * 60 * 60_000;

/**
 * Operations approved without a background job, such as a deploy that waits
 * for approval: the deploy queue runs it, so Redis need not be on.
 */
export type ApprovalHandler = (
	input: Record<string, unknown>,
	decidedBy: { id: string; email: string; role: string },
) => Promise<void>;

const shared = globalThis as unknown as {
	__abhashApprovalHandlers?: Map<string, ApprovalHandler>;
};
shared.__abhashApprovalHandlers ??= new Map();
const handlers = shared.__abhashApprovalHandlers;

export const registerApprovalHandler = (
	operation: string,
	handler: ApprovalHandler,
) => {
	handlers.set(operation, handler);
};

export type Approval = typeof abhashApproval.$inferSelect;

export class ApprovalRequiredError extends Error {
	constructor(public readonly approval: Approval) {
		super(
			`This action needs approval. Waiting for a person to review request ${approval.id}.`,
		);
	}
}

/** Whether this actor's key makes `type` wait for a person. */
export const needsApproval = async (actor: Actor, destructive: boolean) => {
	if (actor.type === "user" || actor.type === "system") return false;
	const policy = actor.keyId ? await getKeyPolicy(actor.keyId) : null;
	const mode = policy?.approvalMode ?? "destructive";
	if (mode === "none") return false;
	if (mode === "all") return true;
	return destructive;
};

export const createApproval = async (input: {
	organizationId: string;
	actor: Actor;
	operation: string;
	summary: string;
	payload: Record<string, unknown>;
}) => {
	const [row] = await db
		.insert(abhashApproval)
		.values({
			organizationId: input.organizationId,
			requester: input.actor,
			operation: input.operation,
			summary: input.summary,
			input: input.payload,
			expiresAt: new Date(Date.now() + APPROVAL_TTL_MS),
		})
		.returning();
	if (!row) throw new Error("Could not record the approval request");
	await createAuditLog({
		organizationId: input.organizationId,
		// The actor id is an agent, not a user row, so it goes in metadata.
		userId: null,
		userEmail: input.actor.name ?? input.actor.type,
		userRole: input.actor.type,
		action: "create",
		resourceType: "approval",
		resourceId: row.id,
		resourceName: input.summary,
		metadata: {
			operation: input.operation,
			actorType: input.actor.type,
			actorId: input.actor.id,
			apiKeyId: input.actor.keyId,
		},
	});
	await emitEvent(input.organizationId, "approval.requested", {
		approvalId: row.id,
		operation: input.operation,
		summary: input.summary,
		requester: input.actor.name ?? input.actor.type,
	});
	return row;
};

const expireStale = () =>
	db
		.update(abhashApproval)
		.set({ status: "expired" })
		.where(
			and(
				eq(abhashApproval.status, "pending"),
				lt(abhashApproval.expiresAt, new Date()),
			),
		);

export const listApprovals = async (
	organizationId: string,
	status?: Approval["status"],
) => {
	await expireStale();
	return db.query.abhashApproval.findMany({
		where: and(
			eq(abhashApproval.organizationId, organizationId),
			...(status ? [eq(abhashApproval.status, status)] : []),
		),
		orderBy: [desc(abhashApproval.createdAt)],
		limit: 100,
	});
};

export const getApproval = async (organizationId: string, id: string) => {
	await expireStale();
	return db.query.abhashApproval.findFirst({
		where: and(
			eq(abhashApproval.id, id),
			eq(abhashApproval.organizationId, organizationId),
		),
	});
};

/**
 * Runs exactly the request that was recorded, attributed to both the agent
 * that asked and the person who approved it. The stored input is never
 * merged with anything the agent sends later.
 */
export const decideApproval = async (input: {
	organizationId: string;
	id: string;
	approve: boolean;
	decidedBy: { id: string; email: string; role: string };
	reason?: string;
}) => {
	const approval = await getApproval(input.organizationId, input.id);
	if (!approval) throw new Error("Approval not found");
	// Checked before the claim, so the request stays pending for later.
	const handler = handlers.get(approval.operation);
	if (input.approve && approval.status === "pending" && !handler) {
		await assertJobsEnabled();
	}
	const decided = {
		decidedBy: input.decidedBy.id,
		decidedAt: new Date(),
		reason: input.reason ?? null,
	};
	// The decision is claimed in one statement. Reading "pending" and then
	// acting on it let two approvals arrive together and both run the job.
	const [claimed] = await db
		.update(abhashApproval)
		.set({ ...decided, status: input.approve ? "approved" : "rejected" })
		.where(
			and(
				eq(abhashApproval.id, approval.id),
				eq(abhashApproval.status, "pending"),
			),
		)
		.returning({ id: abhashApproval.id });
	if (!claimed) {
		const current = await getApproval(input.organizationId, input.id);
		throw new Error(
			`This request is already ${current?.status ?? approval.status}`,
		);
	}
	if (input.approve && handler) {
		try {
			await handler(approval.input, input.decidedBy);
			await db
				.update(abhashApproval)
				.set({ ...decided, status: "executed" })
				.where(eq(abhashApproval.id, approval.id));
		} catch (error) {
			await db
				.update(abhashApproval)
				.set({
					...decided,
					status: "failed",
					reason: error instanceof Error ? error.message : String(error),
				})
				.where(eq(abhashApproval.id, approval.id));
			throw error;
		}
	} else if (input.approve) {
		const definition = getJobDefinition(approval.operation);
		if (!definition) throw new Error(`Unknown operation ${approval.operation}`);
		try {
			const job = await enqueueJob(approval.operation, approval.input, {
				actor: {
					...approval.requester,
					name: `${approval.requester.name ?? approval.requester.type} (approved by ${input.decidedBy.email})`,
				},
				organizationId: approval.organizationId,
			});
			await db
				.update(abhashApproval)
				.set({ ...decided, status: "executed", jobId: job.id })
				.where(eq(abhashApproval.id, approval.id));
		} catch (error) {
			await db
				.update(abhashApproval)
				.set({
					...decided,
					status: "failed",
					reason: error instanceof Error ? error.message : String(error),
				})
				.where(eq(abhashApproval.id, approval.id));
			throw error;
		}
	}
	await createAuditLog({
		organizationId: input.organizationId,
		userId: input.decidedBy.id,
		userEmail: input.decidedBy.email,
		userRole: input.decidedBy.role,
		action: "update",
		resourceType: "approval",
		resourceId: approval.id,
		resourceName: approval.summary,
		metadata: { approved: input.approve, reason: input.reason },
	});
	return getApproval(input.organizationId, input.id);
};

/**
 * Enqueues a job, or records an approval request when the actor's key says
 * a person has to see it first. Every phase that runs infrastructure work
 * goes through here instead of calling enqueueJob directly.
 */
export const enqueueJobForActor = async (
	type: string,
	input: unknown,
	options: { actor: Actor; organizationId: string },
) => {
	const definition = getJobDefinition(type);
	if (!definition) throw new Error(`Unknown job type: ${type}`);
	await assertJobsEnabled();
	const parsed = definition.input.parse(input);
	const destructive =
		typeof definition.destructive === "function"
			? definition.destructive(parsed)
			: (definition.destructive ?? false);
	if (await needsApproval(options.actor, destructive)) {
		const approval = await createApproval({
			organizationId: options.organizationId,
			actor: options.actor,
			operation: type,
			summary: definition.title(parsed),
			payload: parsed as Record<string, unknown>,
		});
		return { approval, job: null };
	}
	const job = await enqueueJob(type, parsed, {
		actor: options.actor,
		organizationId: options.organizationId,
	});
	return { approval: null, job };
};
