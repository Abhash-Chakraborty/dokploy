import {
	ACTIVE_STATUSES,
	type CiJobStatus,
	type WorkflowJobPayload,
	wantsDokployRunner,
} from "./decide";
import type { CiJob } from "./jobs";
import { RUNNER_GONE_REASON } from "./placement";

/** The parts of a workflow run (REST "List workflow runs") the poller reads. */
export type ApiRun = {
	id: number;
	status?: string | null;
	head_branch?: string | null;
	head_sha?: string | null;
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
	| { job: ApiJob; action: "taken" };

type Known = Pick<CiJob, "id" | "status" | "runnerName"> &
	Partial<Pick<CiJob, "reason">>;

const isActive = (status: CiJobStatus) => ACTIVE_STATUSES.includes(status);

/**
 * Which jobs GitHub listed need the webhook path, and as what event. Keyed
 * on the job id, so a job the webhook already reported is left alone, and a
 * job GitHub already gave to a runner or finished never gets a new runner.
 */
export const selectPollActions = (
	jobs: ApiJob[],
	known: Known[],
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
				break;
			case "in_progress":
				if (ran && (ran.status === "starting" || ran.status === "waiting"))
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
							(ran.status === "error" && ran.reason === RUNNER_GONE_REASON))) ||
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
