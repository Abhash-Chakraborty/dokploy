import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { github } from "../../../db/schema";
import { type CommitState, postCommitStatus } from "../github/hub";
import type { CiJobStatus } from "./decide";
import type { CiJob } from "./jobs";

export type JobStatusReport = {
	context: string;
	state: CommitState;
	description: string;
};

const took = (job: CiJob): string => {
	if (!job.startedAt || !job.finishedAt) return "";
	const seconds = Math.round(
		(Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 1000,
	);
	if (!Number.isFinite(seconds) || seconds < 0) return "";
	return seconds < 120
		? ` in ${seconds} s`
		: ` in ${Math.round(seconds / 60)} min`;
};

// Starting and waiting are short steps between queued and running, so they
// would only add noise to the pull request.
const REPORTED: Partial<
	Record<CiJobStatus, { state: CommitState; text: (job: CiJob) => string }>
> = {
	queued: { state: "pending", text: () => "Waiting for a Dokploy runner" },
	running: {
		state: "pending",
		text: (job) =>
			job.targetName ? `Running on ${job.targetName}` : "Running",
	},
	succeeded: { state: "success", text: (job) => `Passed${took(job)}` },
	failed: { state: "failure", text: (job) => `Failed${took(job)}` },
	timed_out: { state: "failure", text: () => "Timed out" },
	cancelled: { state: "error", text: () => "Cancelled" },
	expired: { state: "error", text: () => "No runner was free in time" },
	// A job can be skipped after it was queued, and a commit status has no
	// neutral state, so success is the only way to clear the pending one.
	skipped: { state: "success", text: () => "Skipped" },
	error: {
		state: "error",
		text: (job) => job.reason ?? "Dokploy couldn't run this job",
	},
};

export const jobStatusContext = (job: Pick<CiJob, "workflow" | "name">) =>
	`SAITS Deploy · ${[job.workflow, job.name].filter(Boolean).join(" / ") || "job"}`;

/** What to post for a job whose status changed, or null when nothing should be posted. */
export const jobStatusReport = (
	previous: CiJob | undefined,
	job: CiJob,
): JobStatusReport | null => {
	if (previous?.status === job.status) return null;
	if (!job.sha) return null;
	const reported = REPORTED[job.status];
	if (!reported) return null;
	// Skipped jobs only need a status when one is already showing.
	if (
		job.status === "skipped" &&
		(!previous || !REPORTED[previous.status] || previous.status === "skipped")
	)
		return null;
	return {
		context: jobStatusContext(job),
		state: reported.state,
		description: reported.text(job),
	};
};

const post = async (job: CiJob, report: JobStatusReport) => {
	const [owner, repo] = job.repo.split("/");
	if (!owner || !repo || !job.sha) return;
	const provider = await db.query.github.findFirst({
		where: eq(github.githubId, job.githubId),
	});
	if (
		!provider?.githubAppId ||
		!provider.githubPrivateKey ||
		!provider.githubInstallationId
	)
		return;
	await postCommitStatus(provider, owner, repo, job.sha, {
		...report,
		targetUrl: job.url ?? undefined,
	});
};

// GitHub keeps whichever status arrives last, so posts for one job are chained
// to keep a slow "running" from landing after "passed".
const shared = globalThis as unknown as {
	__abhashCiStatusChains?: Map<string, Promise<void>>;
};
const chains = (shared.__abhashCiStatusChains ??= new Map());

const enqueue = (job: CiJob, report: JobStatusReport) => {
	const next: Promise<void> = (chains.get(job.id) ?? Promise.resolve())
		.then(() => post(job, report))
		.catch((error: unknown) =>
			console.warn(
				`[ci] status for ${job.repo} job ${job.id}: ${error instanceof Error ? error.message : String(error)}`,
			),
		)
		.finally(() => {
			if (chains.get(job.id) === next) chains.delete(job.id);
		});
	chains.set(job.id, next);
};

/**
 * Posts a commit status through the GitHub App for every job whose status
 * changed, so Dokploy-run jobs show up on the pull request under the app's
 * own name and logo. Runs in the background; a failed call is only logged.
 */
export const announceJobStatusChanges = (before: CiJob[], after: CiJob[]) => {
	const previous = new Map(before.map((job) => [job.id, job]));
	for (const job of after) {
		const report = jobStatusReport(previous.get(job.id), job);
		if (!report) continue;
		enqueue(job, report);
	}
};
