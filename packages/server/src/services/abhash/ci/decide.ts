import type { CiRepoSettings, CiSettings } from "./settings";
import { isSizeLabel, parseCiSize } from "./sizes";

export const RUNNER_LABELS = ["self-hosted", "dokploy"] as const;
// Labels a JIT runner answers to besides its own: the defaults GitHub adds.
const IMPLIED_LABELS = new Set(["linux", "x64", "arm64"]);

export const BLOCKED_REASON = "Blocked: workflow has a critical finding";

export type WorkflowJobPayload = {
	action: string;
	workflow_job?: {
		id: number;
		run_id: number;
		name?: string | null;
		workflow_name?: string | null;
		labels?: string[];
		head_branch?: string | null;
		html_url?: string | null;
		conclusion?: string | null;
		runner_name?: string | null;
		run_attempt?: number;
		head_sha?: string | null;
		status?: string | null;
		created_at?: string | null;
		started_at?: string | null;
		completed_at?: string | null;
		runner_group_name?: string | null;
		steps?: {
			number: number;
			name: string;
			status: string;
			conclusion?: string | null;
			started_at?: string | null;
			completed_at?: string | null;
		}[];
	};
	repository?: {
		full_name?: string;
		fork?: boolean;
		default_branch?: string | null;
	};
	sender?: { login?: string | null };
};

export type CiJobStatus =
	| "queued"
	| "starting"
	| "waiting"
	| "running"
	| "succeeded"
	| "failed"
	| "cancelled"
	| "skipped"
	| "error"
	| "expired"
	| "timed_out";

export const ACTIVE_STATUSES: CiJobStatus[] = [
	"starting",
	"waiting",
	"running",
];

export type Decision =
	| { kind: "ignore"; reason: string }
	| { kind: "skip"; reason: string }
	| { kind: "queue" }
	| { kind: "started"; runnerName: string | null }
	| { kind: "finished"; status: CiJobStatus; runnerName: string | null };

/**
 * A job is ours when it asks for the dokploy label. GitHub matches a job to any
 * runner whose labels include all of the job's, so `runs-on: dokploy` (often
 * from `${{ vars.CI_RUNNER || 'dokploy' }}`) fits our runners without
 * self-hosted.
 */
export const wantsDokployRunner = (labels: string[] | undefined): boolean =>
	(labels ?? []).some((l) => l.toLowerCase() === "dokploy");

export const conclusionStatus = (conclusion?: string | null): CiJobStatus => {
	switch (conclusion) {
		case "success":
			return "succeeded";
		case "cancelled":
			return "cancelled";
		case "skipped":
		case "neutral":
			return "skipped";
		default:
			return "failed";
	}
};

/**
 * What to do with a workflow_job webhook. `fromFork` is null when GitHub
 * couldn't say where the run's code came from; that counts as a fork.
 */
export const decideWorkflowJob = (input: {
	payload: WorkflowJobPayload;
	settings: Pick<CiSettings, "enabled">;
	repo: Pick<CiRepoSettings, "allowForks">;
	fromFork: boolean | null;
	/** The workflow has a critical audit finding at this commit and blocking is on. */
	workflowBlocked?: boolean;
}): Decision => {
	const { payload, settings, repo, fromFork, workflowBlocked } = input;
	const job = payload.workflow_job;
	if (!job) return { kind: "ignore", reason: "No workflow job in the event" };
	const runnerName = job.runner_name || null;

	if (payload.action === "in_progress") return { kind: "started", runnerName };
	if (payload.action === "completed")
		return {
			kind: "finished",
			status: conclusionStatus(job.conclusion),
			runnerName,
		};
	if (payload.action !== "queued")
		return { kind: "ignore", reason: `Nothing to do for ${payload.action}` };

	if (!wantsDokployRunner(job.labels))
		return { kind: "ignore", reason: "Not meant for a Dokploy runner" };
	const extra = (job.labels ?? []).filter((l) => {
		const lower = l.toLowerCase();
		return (
			!(RUNNER_LABELS as readonly string[]).includes(lower) &&
			!IMPLIED_LABELS.has(lower) &&
			!isSizeLabel(lower)
		);
	});
	if (extra.length > 0)
		return {
			kind: "skip",
			reason: `Asks for labels the runner doesn't have: ${extra.join(", ")}`,
		};
	const size = parseCiSize(job.labels, { cpus: 1, memoryGb: 1 });
	if ("error" in size) return { kind: "skip", reason: size.error };
	if (!settings.enabled) return { kind: "skip", reason: "CI runners are off" };
	if (fromFork !== false && !repo.allowForks)
		return {
			kind: "skip",
			reason:
				fromFork === null
					? "Couldn't confirm the run isn't from a fork"
					: "Pull request from a fork; this repository doesn't allow them",
		};
	if (workflowBlocked) return { kind: "skip", reason: BLOCKED_REASON };
	return { kind: "queue" };
};
