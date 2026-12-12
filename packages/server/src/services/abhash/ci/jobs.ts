import { getSetting, setSetting } from "../flags";
import type { CiJobStatus } from "./decide";

export type CiJob = {
	/** GitHub's workflow job id: the job that asked for this runner. */
	id: string;
	organizationId: string;
	githubId: string;
	repo: string;
	runId: number;
	workflow: string | null;
	name: string | null;
	branch: string | null;
	url: string | null;
	status: CiJobStatus;
	reason: string | null;
	target: string | null;
	targetName: string | null;
	runnerName: string | null;
	cacheVolume: string | null;
	/** Names the job's containers: the job id, or the warm runner it took. */
	slot?: string | null;
	/** The job's runner labels, lowercased; size and arch come from them. */
	labels?: string[];
	/** A failed job's workspace stays until then for debugging. */
	keptUntil?: string | null;
	attempts: number;
	queuedAt: string;
	launchedAt: string | null;
	startedAt: string | null;
	finishedAt: string | null;
};

const KEY = "ci.jobs";
const KEEP = 300;

// One Dokploy process owns the queue, so a promise chain is enough to keep
// concurrent webhooks from overwriting each other's changes.
const shared = globalThis as unknown as {
	__abhashCiJobsWrite?: Promise<unknown>;
};

const read = async (): Promise<CiJob[]> => {
	const stored = await getSetting<CiJob[]>(KEY, []);
	return Array.isArray(stored) ? stored : [];
};

const write = <T>(change: (jobs: CiJob[]) => { jobs: CiJob[]; result: T }) => {
	const next = (shared.__abhashCiJobsWrite ?? Promise.resolve()).then(
		async () => {
			const { jobs, result } = change(await read());
			const kept = [...jobs]
				.sort((a, b) => b.queuedAt.localeCompare(a.queuedAt))
				.slice(0, KEEP);
			await setSetting(KEY, kept);
			return result;
		},
	);
	shared.__abhashCiJobsWrite = next.catch(() => {});
	return next;
};

export const listCiJobs = async (organizationId?: string): Promise<CiJob[]> => {
	const jobs = await read();
	return organizationId
		? jobs.filter((j) => j.organizationId === organizationId)
		: jobs;
};

export const findCiJob = async (id: string): Promise<CiJob | null> =>
	(await read()).find((j) => j.id === id) ?? null;

export const findCiJobByRunner = async (
	runnerName: string,
): Promise<CiJob | null> =>
	(await read()).find((j) => j.runnerName === runnerName) ?? null;

/** Adds the job unless GitHub already told us about it (webhooks retry). */
export const insertCiJob = (job: CiJob): Promise<boolean> =>
	write((jobs) =>
		jobs.some((j) => j.id === job.id)
			? { jobs, result: false }
			: { jobs: [job, ...jobs], result: true },
	);

export const patchCiJob = (
	id: string,
	patch: Partial<CiJob> | ((job: CiJob) => Partial<CiJob> | null),
): Promise<CiJob | null> =>
	write((jobs) => {
		let updated: CiJob | null = null;
		const next = jobs.map((j) => {
			if (j.id !== id) return j;
			const change = typeof patch === "function" ? patch(j) : patch;
			if (!change) return j;
			updated = { ...j, ...change };
			return updated;
		});
		return { jobs: next, result: updated as CiJob | null };
	});
