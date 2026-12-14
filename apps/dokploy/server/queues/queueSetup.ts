import { IS_CLOUD } from "@dokploy/server";
import { registerApprovalHandler } from "@dokploy/server/services/abhash/agents/approvals";
import {
	getPressure,
	holdReason,
} from "@dokploy/server/services/abhash/builds/placement";
import { registerCiDeployQueue } from "@dokploy/server/services/abhash/ci/deploy-on-ci";
import {
	execAsync,
	execAsyncRemote,
} from "@dokploy/server/utils/process/execAsync";
import { resolveBuildsConcurrency } from "./concurrency";
import {
	afterQueued,
	applyDeployGuards,
	DEPLOY_APPROVAL_OPERATION,
	markIfStopped,
	type QueueOutcome,
} from "./deploy-pipeline";
import { processDeploymentJob } from "./deployments-queue";
import { type InMemoryJob, InMemoryQueue } from "./in-memory-queue";
import { placeDeploymentJob } from "./placement";
import type { DeploymentJob } from "./queue-types";

/**
 * Deployment queue.
 *
 * Self-hosted uses an in-memory, per-group FIFO queue with configurable
 * concurrency per server. Cloud does not use the queue at all — deployments
 * run directly in the background — so we expose a no-op.
 */

interface DeploymentQueue {
	add: (
		name: string,
		data: DeploymentJob,
		opts?: Record<string, unknown>,
	) => Promise<QueueOutcome>;
	getJobs: (states?: Array<"waiting" | "active">) => Promise<InMemoryJob[]>;
	close: () => Promise<void>;
	on: (...args: unknown[]) => void;
	run: () => Promise<void>;
	removeWaiting: (predicate: (data: DeploymentJob) => boolean) => number;
	clearWaiting: () => number;
}

const createNoopQueue = (): DeploymentQueue => ({
	add: () =>
		Promise.resolve({
			id: "noop",
			status: "queued",
			replaced: 0,
			stoppedRunning: false,
		}),
	getJobs: () => Promise.resolve([]),
	close: () => Promise.resolve(),
	on: () => {},
	run: () => Promise.resolve(),
	removeWaiting: () => 0,
	clearWaiting: () => 0,
});

const createInMemoryQueue = (): DeploymentQueue => {
	const queue: InMemoryQueue = new InMemoryQueue({
		resolveConcurrency: resolveBuildsConcurrency,
		prepare: (data) => placeDeploymentJob(data, (t) => queue.activeCount(t)),
		holdReason: async (partition) => holdReason(await getPressure(partition)),
	});
	queue.process(async (job) => {
		await processDeploymentJob(job);
		await markIfStopped(job).catch(() => {});
	});

	return {
		add: async (_name, data) => {
			const guarded = await applyDeployGuards(data);
			if (guarded) return guarded;
			const { id, superseded } = await queue.add(data);
			const active = (await queue.getJobs(["active"])).filter(
				(job) => job.id !== id,
			);
			const stoppedRunning = await afterQueued(data, superseded, active);
			return {
				id,
				status: "queued",
				replaced: superseded.length,
				stoppedRunning,
			};
		},
		getJobs: (states) => queue.getJobs(states),
		close: () => queue.close(),
		on: () => {},
		run: () => queue.run(),
		removeWaiting: (predicate) => queue.removeWaiting(predicate),
		clearWaiting: () => queue.clearWaiting(),
	};
};

// Use a global singleton so the deployment queue is shared across every module
// instance. In dev (tsx/Next) the same file can be evaluated more than once
// (relative import in server.ts vs `@/` alias in the routers); without this the
// worker and the `add()` calls would land on different queue instances.
const globalForQueue = globalThis as unknown as {
	__dokployDeploymentQueue?: DeploymentQueue;
};

if (!globalForQueue.__dokployDeploymentQueue) {
	globalForQueue.__dokployDeploymentQueue = !IS_CLOUD
		? createInMemoryQueue()
		: createNoopQueue();
}

const myQueue: DeploymentQueue = globalForQueue.__dokployDeploymentQueue;

registerApprovalHandler(DEPLOY_APPROVAL_OPERATION, async (input) => {
	await myQueue.add("deployments", {
		...(input as unknown as DeploymentJob),
		pass: "approved",
	});
});

// "Deploy when CI passes" runs inside the CI poller in @dokploy/server and
// queues its deploys here, like a push would.
registerCiDeployQueue(async (job) => {
	const base = {
		titleLog: job.title,
		descriptionLog: job.description,
		type: "deploy" as const,
		server: !!job.serverId,
		serverId: job.serverId ?? undefined,
		requestedBy: { kind: "automatic" as const, source: job.source },
	};
	return myQueue.add(
		"deployments",
		job.serviceType === "compose"
			? { ...base, applicationType: "compose", composeId: job.serviceId }
			: {
					...base,
					applicationType: "application",
					applicationId: job.serviceId,
				},
		{ removeOnComplete: true, removeOnFail: true },
	);
});

/** Start processing jobs. Called once on server startup (self-hosted). */
export const startDeploymentWorker = () => myQueue.run();

export const getJobsByApplicationId = async (applicationId: string) => {
	const jobs = await myQueue.getJobs();
	return jobs.filter(
		(job) => (job.data as any)?.applicationId === applicationId,
	);
};

export const getJobsByComposeId = async (composeId: string) => {
	const jobs = await myQueue.getJobs();
	return jobs.filter((job) => (job.data as any)?.composeId === composeId);
};

if (!IS_CLOUD) {
	process.on("SIGTERM", () => {
		myQueue.close();
		process.exit(0);
	});
}

export const cleanQueuesByApplication = async (applicationId: string) => {
	const removed = myQueue.removeWaiting(
		(data) => (data as any)?.applicationId === applicationId,
	);
	if (removed > 0) {
		console.log(
			`Removed ${removed} waiting job(s) for application ${applicationId}`,
		);
	}
};

export const cleanQueuesByCompose = async (composeId: string) => {
	const removed = myQueue.removeWaiting(
		(data) => (data as any)?.composeId === composeId,
	);
	if (removed > 0) {
		console.log(`Removed ${removed} waiting job(s) for compose ${composeId}`);
	}
};

export const cleanAllDeploymentQueue = async () => {
	myQueue.clearWaiting();
	return true;
};

export const killDockerBuild = async (
	type: "application" | "compose",
	serverId: string | null,
) => {
	try {
		if (type === "application") {
			const command = `pkill -2 -f "docker build"`;

			if (serverId) {
				await execAsyncRemote(serverId, command);
			} else {
				await execAsync(command);
			}
		} else if (type === "compose") {
			const command = `pkill -2 -f "docker compose"`;

			if (serverId) {
				await execAsyncRemote(serverId, command);
			} else {
				await execAsync(command);
			}
		}
	} catch (error) {
		console.error(error);
	}
};

export { myQueue };
