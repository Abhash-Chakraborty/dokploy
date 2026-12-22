import { getSetting, setSetting } from "../flags";
import { ACTIVE_STATUSES, type CiJobStatus } from "./decide";
import { RUNNER_GONE_REASON } from "./placement";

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
	/**
	 * A finished job's Docker daemon stays warm until then, cleaned, for the
	 * next job of the same repository, which takes it over instead of
	 * starting a new one.
	 */
	parkedUntil?: string | null;
	/** Memory the queue planned for this job at its peak, in GB. */
	planGb?: number | null;
	/**
	 * A job whose runner didn't start waits until then for its next try, so
	 * it never holds up the jobs queued behind it.
	 */
	retryAfter?: string | null;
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

/** Patches whichever job holds the runner now, which can change mid-launch. */
export const patchCiJobByRunner = (
	runnerName: string,
	patch: (job: CiJob) => Partial<CiJob> | null,
): Promise<CiJob | null> =>
	write((jobs) => {
		let updated: CiJob | null = null;
		const next = jobs.map((j) => {
			if (updated || j.runnerName !== runnerName) return j;
			const change = patch(j);
			if (!change) return j;
			updated = { ...j, ...change };
			return updated;
		});
		return { jobs: next, result: updated as CiJob | null };
	});

export const RUNNER_TOOK_OTHER_JOB_REASON =
	"Its runner took another job; waiting for a new one";

// The fields that follow a runner from one job record to another.
const runnerFields = (
	job: CiJob,
): Pick<
	CiJob,
	| "status"
	| "reason"
	| "target"
	| "targetName"
	| "runnerName"
	| "cacheVolume"
	| "slot"
	| "launchedAt"
	| "startedAt"
	| "keptUntil"
	| "finishedAt"
	| "planGb"
> => ({
	status: job.status,
	reason: job.reason,
	target: job.target,
	targetName: job.targetName,
	runnerName: job.runnerName,
	cacheVolume: job.cacheVolume,
	// Containers are named after the job a runner was started for, so the
	// name has to travel with the runner.
	slot: job.runnerName ? (job.slot ?? job.id) : null,
	launchedAt: job.launchedAt,
	startedAt: job.startedAt,
	keptUntil: job.keptUntil ?? null,
	finishedAt: job.finishedAt,
	// The memory planned on that server belongs to the runner's daemon.
	planGb: job.planGb ?? null,
});

const holdsRunner = (job: CiJob) =>
	ACTIVE_STATUSES.includes(job.status) ||
	(job.status === "error" && job.reason === RUNNER_GONE_REASON);

/**
 * GitHub gives an idle runner any queued job its labels match, so the
 * runner started for one job can run another. The record of the job it
 * really runs takes the runner. The job it was started for takes that
 * job's own runner if it had one, otherwise it goes back to the queue.
 * Attempts stay with each record, so the next runner name is still unique.
 */
export const moveRunner = (
	jobs: CiJob[],
	input: { runnerName: string; jobId: string; fresh: CiJob },
): { jobs: CiJob[]; from: CiJob | null; requeued: boolean } => {
	const holder = jobs.find((j) => j.runnerName === input.runnerName);
	if (!holder || holder.id === input.jobId || !holdsRunner(holder))
		return { jobs, from: null, requeued: false };
	const taken = jobs.find((j) => j.id === input.jobId) ?? null;
	const swap = !!taken?.runnerName && holdsRunner(taken);
	const moved: CiJob = { ...(taken ?? input.fresh), ...runnerFields(holder) };
	const left: CiJob = swap
		? { ...holder, ...runnerFields(taken as CiJob) }
		: {
				...holder,
				status: "queued",
				reason: RUNNER_TOOK_OTHER_JOB_REASON,
				target: null,
				targetName: null,
				runnerName: null,
				cacheVolume: null,
				slot: null,
				launchedAt: null,
				startedAt: null,
				keptUntil: null,
				finishedAt: null,
				planGb: null,
			};
	const next = jobs.map((j) =>
		j.id === holder.id ? left : j.id === moved.id ? moved : j,
	);
	return {
		jobs: taken ? next : [moved, ...next],
		from: holder,
		requeued: !swap,
	};
};

export const attributeRunner = (input: {
	runnerName: string;
	jobId: string;
	fresh: CiJob;
}): Promise<{ from: CiJob | null; requeued: boolean }> =>
	write((jobs) => {
		const { jobs: next, from, requeued } = moveRunner(jobs, input);
		return { jobs: next, result: { from, requeued } };
	});
