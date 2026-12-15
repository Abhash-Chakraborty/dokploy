import {
	ACTIVE_STATUSES,
	type CiJobStatus,
	type WorkflowJobPayload,
	wantsDokployRunner,
} from "./decide";
import type { CiJob } from "./jobs";
import {
	FINISHED_FIRST_REASON,
	IDLE_REASON,
	RUNNER_GONE_REASON,
	TAKEN_REASON,
} from "./placement";

/** The parts of a workflow run (REST "List workflow runs") the poller reads. */
export type ApiRun = {
	id: number;
	status?: string | null;
	head_branch?: string | null;
	head_sha?: string | null;
	updated_at?: string | null;
	head_repository?: { full_name?: string | null } | null;
	repository?: { full_name?: string | null; fork?: boolean } | null;
	actor?: { login?: string | null } | null;
	triggering_actor?: { login?: string | null } | null;
};

/** The parts of a workflow job (REST "List jobs for a workflow run") the poller reads. */
export type ApiJob = {
	id: number;
	run_id: number;
	status: string;
	conclusion?: string | null;
	labels?: string[];
	runner_name?: string | null;
	runner_group_name?: string | null;
	name?: string | null;
	workflow_name?: string | null;
	head_branch?: string | null;
	head_sha?: string | null;
	html_url?: string | null;
	run_attempt?: number;
	created_at?: string | null;
	started_at?: string | null;
	completed_at?: string | null;
	steps?: {
		number: number;
		name: string;
		status: string;
		conclusion?: string | null;
		started_at?: string | null;
		completed_at?: string | null;
	}[];
};

export type PollAction =
	/** Fed to the webhook handler as a `workflow_job` event with this action. */
	| { job: ApiJob; action: "queued" | "in_progress" | "completed" }
	/** Queued here, but a runner that isn't Dokploy's took it on GitHub. */
	| { job: ApiJob; action: "taken" }
	/** Still queued on GitHub, but Dokploy closed its record: queue it again. */
	| { job: ApiJob; action: "requeue" };

type Known = Pick<CiJob, "id" | "status" | "runnerName"> &
	Partial<Pick<CiJob, "reason" | "finishedAt">>;

const isActive = (status: CiJobStatus) => ACTIVE_STATUSES.includes(status);

const runnerGone = (job: Pick<Known, "status" | "reason">) =>
	job.status === "error" && job.reason === RUNNER_GONE_REASON;

/** How long a closed record waits before a job GitHub still queues gets a runner again. */
export const REQUEUE_GRACE_MS = 60_000;

// Records Dokploy closed by itself. Records closed by a decision (a fork,
// CI turned off) or by a person (stopped from the CI page) stay closed.
const REQUEUE_AFTER = new Set([
	TAKEN_REASON,
	FINISHED_FIRST_REASON,
	IDLE_REASON,
	RUNNER_GONE_REASON,
]);

/**
 * Whether a closed record goes back to the queue because GitHub still has
 * its job queued. The grace period lets a result that is on its way (a
 * webhook behind the poll, or the other way round) land first.
 */
export const shouldRequeue = (
	job: Pick<Known, "status" | "reason" | "finishedAt">,
	now: number,
): boolean =>
	job.status !== "queued" &&
	!isActive(job.status) &&
	!!job.reason &&
	REQUEUE_AFTER.has(job.reason) &&
	!!job.finishedAt &&
	now - Date.parse(job.finishedAt) >= REQUEUE_GRACE_MS;

/**
 * Which jobs GitHub listed need the webhook path, and as what event. Keyed
 * on the job id, so a job the webhook already reported is left alone, and a
 * job GitHub already gave to a runner or finished never gets a new runner.
 * A job is judged by the runner GitHub says runs it, which need not be the
 * runner that was started for it.
 */
export const selectPollActions = (
	jobs: ApiJob[],
	known: Known[],
	now = Date.now(),
): PollAction[] => {
	const byId = new Map(known.map((j) => [j.id, j]));
	const byRunner = new Map(
		known.filter((j) => j.runnerName).map((j) => [j.runnerName as string, j]),
	);
	const seen = new Set<number>();
	const actions: PollAction[] = [];
	for (const job of jobs) {
		if (seen.has(job.id)) continue;
		seen.add(job.id);
		if (!wantsDokployRunner(job.labels)) continue;
		const asked = byId.get(String(job.id));
		const ran = job.runner_name ? byRunner.get(job.runner_name) : undefined;
		switch (job.status) {
			case "queued":
				if (!asked) actions.push({ job, action: "queued" });
				else if (shouldRequeue(asked, now))
					actions.push({ job, action: "requeue" });
				break;
			case "in_progress":
				if (
					ran &&
					(ran.status === "starting" ||
						ran.status === "waiting" ||
						// Our runner runs this job but its record is another
						// job's: the start moves the runner to this job's record.
						(ran.id !== String(job.id) &&
							(isActive(ran.status) || runnerGone(ran))))
				)
					actions.push({ job, action: "in_progress" });
				else if (!ran && asked?.status === "queued" && job.runner_name)
					actions.push({ job, action: "taken" });
				break;
			case "completed":
				if (
					(ran &&
						(isActive(ran.status) ||
							// The runner exits when its job ends, so the sweep can
							// see it gone before the next poll brings the result.
							runnerGone(ran))) ||
					asked?.status === "queued" ||
					asked?.status === "waiting"
				)
					actions.push({ job, action: "completed" });
				break;
		}
	}
	return actions;
};

/** The `workflow_job` event GitHub would have sent for this job. */
export const jobPayload = (
	action: "queued" | "in_progress" | "completed",
	job: ApiJob,
	run: ApiRun | null,
	repo: { fullName: string; defaultBranch: string | null },
): WorkflowJobPayload => ({
	action,
	workflow_job: {
		id: job.id,
		run_id: job.run_id,
		name: job.name ?? null,
		workflow_name: job.workflow_name ?? null,
		labels: job.labels ?? [],
		head_branch: job.head_branch ?? run?.head_branch ?? null,
		html_url: job.html_url ?? null,
		conclusion: job.conclusion ?? null,
		runner_name: job.runner_name ?? null,
		run_attempt: job.run_attempt,
		head_sha: job.head_sha ?? run?.head_sha ?? null,
		status: job.status,
		created_at: job.created_at ?? null,
		started_at: job.started_at ?? null,
		completed_at: job.completed_at ?? null,
		runner_group_name: job.runner_group_name ?? null,
		steps: (job.steps ?? []).map((s) => ({
			number: s.number,
			name: s.name,
			status: s.status,
			conclusion: s.conclusion ?? null,
			started_at: s.started_at ?? null,
			completed_at: s.completed_at ?? null,
		})),
	},
	repository: {
		full_name: run?.repository?.full_name ?? repo.fullName,
		fork: run?.repository?.fork,
		default_branch: repo.defaultBranch,
	},
	sender: {
		login: run?.triggering_actor?.login ?? run?.actor?.login ?? null,
	},
});

/**
 * Runs whose jobs to list: what GitHub has queued or in progress, plus the
 * runs of jobs Dokploy still tracks, which may have finished since the last
 * poll. Newest first, at most `limit`.
 */
export const runsToCheck = (
	listed: number[],
	tracked: number[],
	limit = 40,
): number[] =>
	[...new Set([...listed, ...tracked])].sort((a, b) => b - a).slice(0, limit);

const BASE_MS = 15_000;
const MAX_BACKOFF_MS = 10 * 60_000;
/** Below this many requests left, wait for the rate limit window to reset. */
const RESERVE = 50;

/** Wait after `failures` failed polls in a row: 30 s, 1 min, 2 min, up to 10 min. */
export const pollBackoff = (failures: number): number =>
	Math.min(BASE_MS * 2 ** Math.max(0, failures), MAX_BACKOFF_MS);

type Headers = Record<string, string | number | undefined>;

const header = (headers: Headers, name: string): number | null => {
	const value = headers[name];
	if (value === undefined || value === "") return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
};

/**
 * When to ask GitHub again, from its rate limit headers: `retry-after`
 * first, then the reset time once few requests are left, then
 * `x-poll-interval`. Null when nothing says to wait.
 */
export const pauseUntil = (headers: Headers, now: number): number | null => {
	const retryAfter = header(headers, "retry-after");
	if (retryAfter !== null) return now + retryAfter * 1000;
	const remaining = header(headers, "x-ratelimit-remaining");
	const reset = header(headers, "x-ratelimit-reset");
	if (remaining !== null && remaining < RESERVE && reset !== null)
		return Math.max(now, reset * 1000);
	const interval = header(headers, "x-poll-interval");
	if (interval !== null && interval * 1000 > BASE_MS)
		return now + interval * 1000;
	return null;
};

/** Where the run's code came from; null when GitHub didn't say (counts as a fork). */
export const runHeadRepository = (run: ApiRun | null): string | null =>
	run?.head_repository?.full_name ?? null;

/** A job Dokploy still counts as unfinished, to check against GitHub. */
export type ReconcileCandidate = {
	jobId: number;
	repo: string;
	githubId: string;
};

const UNFINISHED: CiJobStatus[] = ["queued", ...ACTIVE_STATUSES];
const RECONCILE_MIN_AGE_MS = 2 * 60_000;
const RECONCILE_EVERY_MS = 60_000;
/** A runner the sweep found gone is checked for this long for GitHub's result. */
const GONE_WINDOW_MS = 3 * 24 * 60 * 60_000;

/**
 * Jobs to ask GitHub about: every runner record that is still queued,
 * starting, waiting or running, or that the sweep ended with a guess, and
 * every history row GitHub never reported finished, including superseded
 * attempts the run listing no longer shows. Each is checked at most once a
 * minute and only after it is a couple of minutes old, least recently
 * checked first.
 */
export const reconcileCandidates = (input: {
	jobs: Pick<
		CiJob,
		"id" | "repo" | "githubId" | "status" | "reason" | "queuedAt" | "finishedAt"
	>[];
	history: {
		jobId: number;
		repo: string;
		githubId: string | null;
		status: string;
		createdAt: Date;
	}[];
	lastChecked: Map<number, number>;
	now: number;
	limit?: number;
}): ReconcileCandidate[] => {
	const { now, lastChecked } = input;
	const out = new Map<number, ReconcileCandidate & { since: number }>();
	const add = (
		jobId: number,
		repo: string,
		githubId: string | null,
		since: number,
	) => {
		if (!githubId || !Number.isSafeInteger(jobId) || jobId <= 0) return;
		if (now - since < RECONCILE_MIN_AGE_MS) return;
		if (now - (lastChecked.get(jobId) ?? 0) < RECONCILE_EVERY_MS) return;
		if (!out.has(jobId)) out.set(jobId, { jobId, repo, githubId, since });
	};
	for (const j of input.jobs) {
		const gone =
			j.status === "error" &&
			j.reason === RUNNER_GONE_REASON &&
			now - Date.parse(j.finishedAt ?? j.queuedAt) < GONE_WINDOW_MS;
		if (UNFINISHED.includes(j.status) || gone)
			add(Number(j.id), j.repo, j.githubId, Date.parse(j.queuedAt));
	}
	for (const h of input.history)
		if (h.status !== "completed")
			add(h.jobId, h.repo, h.githubId, h.createdAt.getTime());
	return [...out.values()]
		.sort(
			(a, b) =>
				(lastChecked.get(a.jobId) ?? 0) - (lastChecked.get(b.jobId) ?? 0) ||
				a.since - b.since,
		)
		.slice(0, input.limit ?? 20)
		.map(({ since: _since, ...c }) => c);
};

/**
 * Whether to list a run's jobs on this pass. A queued run or one that
 * changed since the last look is listed at once; the others at most every
 * `everyMs`, which keeps a fast poll from spending requests on runs that
 * are only working through their steps.
 */
export const shouldListRunJobs = (input: {
	run: Pick<ApiRun, "status" | "updated_at"> | null;
	last: { at: number; updatedAt: string | null } | undefined;
	now: number;
	everyMs?: number;
}): boolean => {
	const { run, last, now } = input;
	if (!last) return true;
	if (run?.status === "queued") return true;
	if (run && (run.updated_at ?? null) !== last.updatedAt) return true;
	return now - last.at >= (input.everyMs ?? 15_000);
};
