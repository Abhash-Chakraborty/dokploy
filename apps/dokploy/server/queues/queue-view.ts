import { db } from "@dokploy/server/db";
import { deployments } from "@dokploy/server/db/schema";
import { desc, eq } from "drizzle-orm";
import { resolveBuildsConcurrency } from "./concurrency";
import type { InMemoryJob } from "./in-memory-queue";
import { averageBuildMs, estimateStartMs } from "./queue-rules";

export type QueueEntry = {
	id: string;
	serviceType: "application" | "compose" | "application-preview";
	serviceId: string;
	title: string;
	state: "waiting" | "active";
	/** 1-based place among the jobs waiting on the same server. */
	position: number | null;
	startsInMs: number | null;
	averageBuildMs: number | null;
	queuedAt: number;
	startedAt: number | null;
	server: string;
	heldBecause: string | null;
	promote: boolean;
};

const serviceIdOf = (job: InMemoryJob) =>
	job.data.applicationType === "compose"
		? job.data.composeId
		: job.data.applicationId;

const averageFor = async (job: InMemoryJob) => {
	const rows = await db.query.deployments.findMany({
		where:
			job.data.applicationType === "compose"
				? eq(deployments.composeId, job.data.composeId)
				: eq(deployments.applicationId, job.data.applicationId),
		orderBy: [desc(deployments.createdAt)],
		columns: { status: true, startedAt: true, finishedAt: true },
		limit: 15,
	});
	return averageBuildMs(rows);
};

/** Every job with its place in line and a rough start estimate. */
export const describeQueue = async (
	jobs: InMemoryJob[],
	now = Date.now(),
): Promise<QueueEntry[]> => {
	const averages = new Map<string, number | null>();
	const concurrency = new Map<string, number>();
	const entries: QueueEntry[] = [];
	const partitions = [...new Set(jobs.map((job) => job.partition))];
	for (const partition of partitions) {
		const inPartition = jobs.filter((job) => job.partition === partition);
		const states = await Promise.all(inPartition.map((job) => job.getState()));
		const active = inPartition.filter((_, i) => states[i] === "active");
		const waiting = inPartition.filter((_, i) => states[i] === "waiting");
		if (!concurrency.has(partition)) {
			concurrency.set(partition, await resolveBuildsConcurrency(partition));
		}
		const slots = concurrency.get(partition) ?? 1;
		const elapsed = active.map((job) => now - (job.processedOn ?? now));
		for (const job of [...active, ...waiting]) {
			const serviceId = serviceIdOf(job);
			if (!averages.has(serviceId)) {
				averages.set(serviceId, await averageFor(job).catch(() => null));
			}
			const average = averages.get(serviceId) ?? null;
			const waitingIndex = waiting.indexOf(job);
			const position = waitingIndex === -1 ? null : waitingIndex + 1;
			entries.push({
				id: job.id,
				serviceType: job.data.applicationType,
				serviceId,
				title: job.data.titleLog,
				state: position === null ? "active" : "waiting",
				position,
				startsInMs:
					position === null
						? null
						: estimateStartMs({
								position,
								activeElapsedMs: elapsed,
								concurrency: slots,
								averageMs: average,
							}),
				averageBuildMs: average,
				queuedAt: job.timestamp,
				startedAt: job.processedOn ?? null,
				server: partition,
				heldBecause: job.heldBecause ?? null,
				promote: !!job.data.promote,
			});
		}
	}
	return entries;
};
