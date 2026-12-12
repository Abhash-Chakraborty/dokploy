import { pickSuperseded } from "./queue-rules";
import type { DeploymentJob } from "./queue-types";

/**
 * In-memory deployment queue for self-hosted instances.
 *
 * Replaces BullMQ/Redis for deployments. The model is per-group FIFO with a
 * configurable concurrency per partition (server):
 *
 * - Jobs are partitioned by `serverId` (the local web server uses the
 *   `LOCAL_PARTITION` key). Each partition runs up to `concurrency` jobs at
 *   the same time, so two different applications can build concurrently.
 * - Within a partition, jobs that belong to the same group (same application
 *   or compose) never run in parallel — they are serialized FIFO. This avoids
 *   two builds of the same service stepping on each other (same code dir,
 *   same container name, etc).
 *
 * The concurrency is resolved lazily per partition through `resolveConcurrency`
 * so it can be gated by the enterprise license at run time (a non-licensed
 * instance always resolves to 1).
 *
 * The public surface (`add`, `getJobs`, `close`, `on`) mirrors the subset of
 * BullMQ used by the routers so it can be a drop-in replacement.
 */

export const LOCAL_PARTITION = "__local__";

export type JobState = "waiting" | "active";

export interface InMemoryJob {
	id: string;
	name: string;
	data: DeploymentJob;
	timestamp: number;
	processedOn?: number;
	finishedOn?: number;
	failedReason?: string;
	/** Why the job is waiting on a busy or full server, if it is. */
	heldBecause?: string;
	partition: string;
	getState: () => Promise<JobState>;
	remove: () => Promise<void>;
}

type Processor = (job: InMemoryJob) => Promise<void>;

/** Resolve the partition key (serverId) a job belongs to. */
export const getPartition = (data: DeploymentJob): string =>
	data.buildTarget ?? data.serverId ?? LOCAL_PARTITION;

/** Resolve the FIFO group a job belongs to (the service being deployed). */
export const getGroup = (data: DeploymentJob): string => {
	if (data.applicationType === "compose") {
		return `compose:${data.composeId}`;
	}
	return `application:${data.applicationId}`;
};

interface InternalJob {
	id: string;
	name: string;
	data: DeploymentJob;
	timestamp: number;
	processedOn?: number;
	finishedOn?: number;
	failedReason?: string;
	state: JobState;
	partition: string;
	group: string;
}

interface Partition {
	heldBecause?: string;
	waiting: InternalJob[];
	/** Groups currently running in this partition. */
	activeGroups: Set<string>;
	active: InternalJob[];
}

export interface InMemoryQueueOptions {
	/**
	 * Returns the max number of jobs that may run in parallel for a given
	 * partition. Called on every scheduling tick so license/config changes are
	 * picked up without restarting the queue. Must return a value >= 1.
	 */
	resolveConcurrency: (partition: string) => Promise<number> | number;
	/** Monotonic clock; injectable for tests. Defaults to Date.now. */
	now?: () => number;
	/** Fills in where the job builds before it is queued. */
	prepare?: (data: DeploymentJob) => Promise<DeploymentJob>;
	/** Why a partition must not start a job now (a full disk), or null. */
	holdReason?: (partition: string) => Promise<string | null>;
	/** How long a held partition waits before asking again. */
	holdRetryMs?: number;
}

export class InMemoryQueue {
	private partitions = new Map<string, Partition>();
	private processor: Processor | null = null;
	private running = false;
	private seq = 0;
	private readonly resolveConcurrency: InMemoryQueueOptions["resolveConcurrency"];
	private readonly now: () => number;
	private readonly options: InMemoryQueueOptions;
	// Builds of one service may land on different servers, so "one at a time
	// per service" is kept across every partition.
	private runningGroups = new Set<string>();
	private retries = new Map<string, ReturnType<typeof setTimeout>>();

	constructor(options: InMemoryQueueOptions) {
		this.options = options;
		this.resolveConcurrency = options.resolveConcurrency;
		this.now = options.now ?? (() => Date.now());
	}

	activeCount(partition: string): number {
		return this.partitions.get(partition)?.active.length ?? 0;
	}

	private getPartitionState(key: string): Partition {
		let partition = this.partitions.get(key);
		if (!partition) {
			partition = { waiting: [], activeGroups: new Set(), active: [] };
			this.partitions.set(key, partition);
		}
		return partition;
	}

	/**
	 * Register the worker that processes each job. Registering a processor also
	 * starts the queue: in dev (tsx/Next) the module that calls `run()` and the
	 * module that calls `add()` can resolve to different instances, so we must
	 * not depend on a separate `run()` call to flip `running` on.
	 */
	process(processor: Processor) {
		this.processor = processor;
		this.running = true;
		this.schedule();
	}

	run() {
		this.running = true;
		this.schedule();
		return Promise.resolve();
	}

	/**
	 * Queues a job. A waiting job of the same service is dropped first and
	 * returned, so only the newest request builds.
	 */
	async add(
		input: DeploymentJob,
	): Promise<{ id: string; superseded: InMemoryJob[] }> {
		const data = this.options.prepare
			? await this.options.prepare(input).catch(() => input)
			: input;
		const superseded: InMemoryJob[] = [];
		for (const partition of this.partitions.values()) {
			const dropped = pickSuperseded(partition.waiting, data);
			if (!dropped.length) continue;
			partition.waiting = partition.waiting.filter(
				(job) => !dropped.includes(job),
			);
			superseded.push(...dropped.map((job) => this.toPublic(job)));
		}
		const id = `job-${++this.seq}`;
		const partitionKey = getPartition(data);
		const job: InternalJob = {
			id,
			name: "deployments",
			data,
			timestamp: this.now(),
			state: "waiting",
			partition: partitionKey,
			group: getGroup(data),
		};
		this.getPartitionState(partitionKey).waiting.push(job);
		this.schedule();
		return { id, superseded };
	}

	private toPublic(job: InternalJob): InMemoryJob {
		return {
			heldBecause:
				job.state === "waiting"
					? this.partitions.get(job.partition)?.heldBecause
					: undefined,
			id: job.id,
			name: job.name,
			partition: job.partition,
			data: job.data,
			timestamp: job.timestamp,
			processedOn: job.processedOn,
			finishedOn: job.finishedOn,
			getState: () => Promise.resolve(job.state),
			remove: () => this.remove(job.id),
		};
	}

	/** Snapshot of jobs in the requested states (defaults to waiting + active). */
	getJobs(states?: JobState[]): Promise<InMemoryJob[]> {
		const wantWaiting = !states || states.includes("waiting");
		const wantActive = !states || states.includes("active");
		const jobs: InMemoryJob[] = [];
		for (const partition of this.partitions.values()) {
			if (wantWaiting) {
				jobs.push(...partition.waiting.map((job) => this.toPublic(job)));
			}
			if (wantActive) {
				jobs.push(...partition.active.map((job) => this.toPublic(job)));
			}
		}
		return Promise.resolve(jobs);
	}

	/** Remove a single waiting job by id. Active jobs cannot be removed. */
	remove(id: string): Promise<void> {
		for (const partition of this.partitions.values()) {
			const before = partition.waiting.length;
			partition.waiting = partition.waiting.filter((job) => job.id !== id);
			if (partition.waiting.length !== before) break;
		}
		return Promise.resolve();
	}

	/** Remove waiting jobs matching a predicate. Active jobs are not affected. */
	removeWaiting(predicate: (data: DeploymentJob) => boolean): number {
		let removed = 0;
		for (const partition of this.partitions.values()) {
			partition.waiting = partition.waiting.filter((job) => {
				const match = predicate(job.data);
				if (match) removed++;
				return !match;
			});
		}
		return removed;
	}

	/** Drop every waiting job across all partitions. */
	clearWaiting(): number {
		let removed = 0;
		for (const partition of this.partitions.values()) {
			removed += partition.waiting.length;
			partition.waiting = [];
		}
		return removed;
	}

	on() {
		// No-op: kept for BullMQ API compatibility (error events, etc).
	}

	close() {
		this.running = false;
		for (const timer of this.retries.values()) clearTimeout(timer);
		this.retries.clear();
		return Promise.resolve();
	}

	private schedule() {
		if (!this.running || !this.processor) return;
		for (const key of this.partitions.keys()) {
			void this.drainPartition(key);
		}
	}

	private async drainPartition(key: string) {
		const partition = this.partitions.get(key);
		if (!partition || !this.processor) return;

		const concurrency = Math.max(1, await this.resolveConcurrency(key));

		if (
			partition.waiting.length > 0 &&
			partition.active.length < concurrency &&
			this.options.holdReason
		) {
			const reason = await this.options.holdReason(key).catch(() => null);
			partition.heldBecause = reason ?? undefined;
			if (reason) {
				if (!this.retries.has(key)) {
					this.retries.set(
						key,
						setTimeout(() => {
							this.retries.delete(key);
							void this.drainPartition(key);
						}, this.options.holdRetryMs ?? 30_000),
					);
				}
				return;
			}
		}

		while (partition.active.length < concurrency) {
			// First waiting job whose service isn't building anywhere.
			const index = partition.waiting.findIndex(
				(job) =>
					!partition.activeGroups.has(job.group) &&
					!this.runningGroups.has(job.group),
			);
			if (index === -1) break;

			const job = partition.waiting.splice(index, 1)[0];
			if (!job) break;
			job.state = "active";
			job.processedOn = this.now();
			partition.activeGroups.add(job.group);
			this.runningGroups.add(job.group);
			partition.active.push(job);

			void this.runJob(job);
		}
	}

	private async runJob(job: InternalJob) {
		try {
			await this.processor?.(this.toPublic(job));
		} catch (error) {
			job.failedReason = error instanceof Error ? error.message : String(error);
			console.error("In-memory deployment job failed", error);
		} finally {
			job.finishedOn = this.now();
			const partition = this.partitions.get(job.partition);
			if (partition) {
				partition.active = partition.active.filter((j) => j.id !== job.id);
				partition.activeGroups.delete(job.group);
			}
			this.runningGroups.delete(job.group);
			// A slot freed up here, and the service may be waiting elsewhere.
			this.schedule();
		}
	}
}
