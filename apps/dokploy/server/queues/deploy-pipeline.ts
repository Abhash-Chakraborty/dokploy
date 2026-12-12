import { db } from "@dokploy/server/db";
import { deployments } from "@dokploy/server/db/schema";
import { createApproval } from "@dokploy/server/services/abhash/agents/approvals";
import {
	findDeployService,
	getServiceDeploySetting,
	guardsForService,
	holdDeploy,
} from "@dokploy/server/services/abhash/deploys/guards";
import { routeDeploy } from "@dokploy/server/services/abhash/deploys/route";
import {
	execAsync,
	execAsyncRemote,
} from "@dokploy/server/utils/process/execAsync";
import { TRPCError } from "@trpc/server";
import { and, desc, eq } from "drizzle-orm";
import { quote } from "shell-quote";
import { type InMemoryJob, LOCAL_PARTITION } from "./in-memory-queue";
import { shouldStopRunning, supersedeKey } from "./queue-rules";
import type { DeploymentJob } from "./queue-types";

export const DEPLOY_APPROVAL_OPERATION = "deploy.service";
export const REPLACED_MESSAGE = "Replaced by a newer deploy";
export const STOPPED_MESSAGE = "Stopped for a newer deploy";

export type QueueOutcome =
	| { id: string; status: "queued"; replaced: number; stoppedRunning: boolean }
	| { id: string; status: "held"; reason: string }
	| { id: string; status: "approval" };

const serviceOf = (data: DeploymentJob) =>
	data.applicationType === "application"
		? { serviceType: "application" as const, serviceId: data.applicationId }
		: data.applicationType === "compose"
			? { serviceType: "compose" as const, serviceId: data.composeId }
			: null;

/**
 * Applies the environment's freeze windows and approval rule. Returns the
 * outcome when the job must not be queued now, or null to queue it.
 */
export const applyDeployGuards = async (
	data: DeploymentJob,
): Promise<QueueOutcome | null> => {
	const ref = serviceOf(data);
	if (!ref) return null;
	const service = await findDeployService(ref.serviceType, ref.serviceId);
	if (!service) return null;
	const { guards, freeze } = await guardsForService(service);
	const requester = data.requestedBy ?? { kind: "automatic" as const };
	const route = routeDeploy({
		freeze,
		requireApproval: guards.requireApproval,
		requester,
		pass: data.pass,
	});
	if (route.action === "run") return null;
	if (route.action === "refuse") {
		throw new TRPCError({
			code: "PRECONDITION_FAILED",
			message: route.message,
		});
	}
	const { pass: _pass, ...job } = data;
	if (route.action === "hold") {
		const row = await holdDeploy({
			service,
			job: job as Record<string, unknown>,
			reason: route.reason,
		});
		return { id: row?.id ?? "held", status: "held", reason: route.reason };
	}
	const approval = await createApproval({
		organizationId: service.organizationId,
		actor:
			requester.kind === "person"
				? { type: "user", id: requester.userId, name: requester.email }
				: { type: "system", name: requester.source ?? "Automatic deploy" },
		operation: DEPLOY_APPROVAL_OPERATION,
		summary: `Deploy ${service.name} in ${service.environmentName}`,
		payload: job as Record<string, unknown>,
	});
	return { id: approval.id, status: "approval" };
};

/** Records a dropped waiting job as a cancelled deployment, so the list shows what happened to it. */
export const recordReplaced = async (job: InMemoryJob) => {
	const ref = serviceOf(job.data);
	if (!ref) return;
	const now = new Date().toISOString();
	await db.insert(deployments).values({
		...(ref.serviceType === "application"
			? { applicationId: ref.serviceId }
			: { composeId: ref.serviceId }),
		title: job.data.titleLog || "Deployment",
		description: job.data.descriptionLog || "",
		status: "cancelled",
		logPath: "",
		errorMessage: REPLACED_MESSAGE,
		createdAt: new Date(job.timestamp).toISOString(),
		finishedAt: now,
	});
};

const runningDeploymentOf = async (data: DeploymentJob) => {
	const ref = serviceOf(data);
	if (!ref) return null;
	return (
		(await db.query.deployments.findFirst({
			where: and(
				ref.serviceType === "application"
					? eq(deployments.applicationId, ref.serviceId)
					: eq(deployments.composeId, ref.serviceId),
				eq(deployments.status, "running"),
			),
			orderBy: [desc(deployments.createdAt)],
		})) ?? null
	);
};

/**
 * Interrupts the build steps of one deployment, the way Kill build does, but
 * only for the shell writing this deployment's log, so other services
 * building on the same server keep going.
 */
export const stopBuildCommand = (logPath: string) =>
	`for p in $(pgrep -f -- ${quote([logPath])}); do [ "$p" != "$$" ] && pkill -INT -P "$p"; done; true`;

const stopRunningBuild = async (active: InMemoryJob) => {
	const deployment = await runningDeploymentOf(active.data);
	if (!deployment?.logPath) return false;
	const command = stopBuildCommand(deployment.logPath);
	if (active.partition === LOCAL_PARTITION) await execAsync(command);
	else await execAsyncRemote(active.partition, command);
	return true;
};

const shared = globalThis as unknown as { __abhashStoppedJobs?: Set<string> };
shared.__abhashStoppedJobs ??= new Set();
const stoppedJobs = shared.__abhashStoppedJobs;

/** Replaced waiting jobs get a row; a running build is stopped when the service asks for it. */
export const afterQueued = async (
	data: DeploymentJob,
	superseded: InMemoryJob[],
	active: InMemoryJob[],
) => {
	await Promise.all(
		superseded.map((job) => recordReplaced(job).catch(() => {})),
	);
	const ref = serviceOf(data);
	if (!ref) return false;
	const { stopRunningBuild: enabled } = await getServiceDeploySetting(
		ref.serviceId,
	);
	if (
		!shouldStopRunning({ incoming: data, active, stopRunningBuild: enabled })
	) {
		return false;
	}
	const key = supersedeKey(data);
	const running = active.find((job) => supersedeKey(job.data) === key);
	if (!running) return false;
	stoppedJobs.add(running.id);
	return stopRunningBuild(running).catch((error) => {
		stoppedJobs.delete(running.id);
		console.error("Could not stop the running build", error);
		return false;
	});
};

/** After a stopped job ends, its deployment reads as cancelled instead of failed. */
export const markIfStopped = async (job: InMemoryJob) => {
	if (!stoppedJobs.delete(job.id)) return;
	const ref = serviceOf(job.data);
	if (!ref) return;
	const latest = await db.query.deployments.findFirst({
		where: and(
			ref.serviceType === "application"
				? eq(deployments.applicationId, ref.serviceId)
				: eq(deployments.composeId, ref.serviceId),
			eq(deployments.status, "error"),
		),
		orderBy: [desc(deployments.createdAt)],
	});
	if (latest) {
		await db
			.update(deployments)
			.set({ status: "cancelled", errorMessage: STOPPED_MESSAGE })
			.where(eq(deployments.deploymentId, latest.deploymentId));
	}
};

export const requesterFrom = (ctx: {
	user: { id: string; email: string; role: string };
}) => ({
	kind: "person" as const,
	userId: ctx.user.id,
	email: ctx.user.email,
	role: ctx.user.role,
});
