import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../../db";
import { abhashCiJob, type CiJobRow } from "../../../db/schema";
import {
	cancelWorkflowRun,
	readRepoFile,
	workflowJobInfo,
	workflowRunInfo,
} from "../github/hub";
import { FAILED_CONCLUSIONS } from "./diagnose";
import {
	diagnoseFailure,
	type FailureMeta,
	failureIsStale,
	failureMarkdown,
	runnerSizeOf,
} from "./failure";
import {
	buildRunGraph,
	parseWorkflowJobs,
	type WorkflowJobSpec,
} from "./graph";
import { ciJobLink, providerFor, readJobLogText } from "./history";
import { type CiJob, listCiJobs } from "./jobs";
import { parseLog, splitLogBySteps, stripAnsi } from "./log-parse";
import { getCiSettings } from "./settings";

/** After this long in the queue a job is shown as stuck. */
export const STUCK_QUEUED_MS = 10 * 60_000;
/** After this long starting a runner a job is shown as stuck. */
export const STUCK_STARTING_MS = 5 * 60_000;

export type CiStuck = { since: string; reason: string };

/** Whether a job waits longer than it should, and why, if Dokploy knows. */
export const stuckState = (
	job: Pick<CiJobRow, "status" | "createdAt">,
	queue: Pick<CiJob, "status" | "reason" | "queuedAt" | "launchedAt"> | null,
	now = Date.now(),
): CiStuck | null => {
	if (job.status === "completed" || job.status === "in_progress") return null;
	if (queue?.status === "starting") {
		const since = queue.launchedAt ?? queue.queuedAt;
		if (now - Date.parse(since) > STUCK_STARTING_MS)
			return {
				since,
				reason: queue.reason ?? "The runner was started but never connected",
			};
		return null;
	}
	const since = new Date(job.createdAt).toISOString();
	if (now - Date.parse(since) <= STUCK_QUEUED_MS) return null;
	return {
		since,
		reason:
			queue?.reason ??
			(queue
				? "Waiting for a free Dokploy runner"
				: "No runner picked it up. Check the job's runs-on labels"),
	};
};

/**
 * Per-repository run numbers ("#42"), in the order Dokploy first saw each
 * run. GitHub's own run number counts per workflow; this one counts per
 * repository so a run can be named without the workflow.
 */
export const runNumbers = async (
	organizationId: string,
	repoKeys: string[],
): Promise<Map<string, Map<number, number>>> => {
	const out = new Map<string, Map<number, number>>();
	if (repoKeys.length === 0) return out;
	const rows = await db
		.select({
			repoKey: abhashCiJob.repoKey,
			runId: abhashCiJob.runId,
			first: sql<string>`min(${abhashCiJob.createdAt})`,
		})
		.from(abhashCiJob)
		.where(
			and(
				eq(abhashCiJob.organizationId, organizationId),
				inArray(abhashCiJob.repoKey, [...new Set(repoKeys)]),
			),
		)
		.groupBy(abhashCiJob.repoKey, abhashCiJob.runId);
	const byRepo = new Map<string, { runId: number; first: number }[]>();
	for (const r of rows)
		byRepo.set(r.repoKey, [
			...(byRepo.get(r.repoKey) ?? []),
			{ runId: Number(r.runId), first: new Date(r.first).getTime() },
		]);
	for (const [repoKey, list] of byRepo) {
		list.sort((a, b) => a.first - b.first || a.runId - b.runId);
		out.set(repoKey, new Map(list.map((r, i) => [r.runId, i + 1])));
	}
	return out;
};

/** "baumatching#42": the repository's name and its run number. */
export const runLabel = (repo: string, number: number | null | undefined) =>
	`${repo.split("/").pop() ?? repo}#${number ?? "?"}`;

/**
 * Finds a run from what a person or agent calls it: a Dokploy job id, a
 * GitHub run id, or "owner/repo#42" (also "repo#42" when unambiguous).
 */
export const resolveRunRef = async (
	organizationId: string,
	ref: string,
): Promise<{
	runId: number;
	attempt: number | null;
	jobId?: string;
} | null> => {
	const value = ref.trim();
	const numbered = /^(?:(.+?)\/)?([\w.-]+)#(\d+)$/.exec(value);
	if (numbered) {
		const name = numbered[2]?.toLowerCase() ?? "";
		const owner = numbered[1]?.toLowerCase();
		const repos = await db
			.selectDistinct({ repoKey: abhashCiJob.repoKey })
			.from(abhashCiJob)
			.where(eq(abhashCiJob.organizationId, organizationId));
		const matches = repos
			.map((r) => r.repoKey)
			.filter((k) =>
				owner ? k === `${owner}/${name}` : k.endsWith(`/${name}`),
			);
		if (matches.length !== 1) return null;
		const numbers = (await runNumbers(organizationId, matches)).get(
			matches[0] ?? "",
		);
		const want = Number(numbered[3]);
		for (const [runId, n] of numbers ?? [])
			if (n === want) return { runId, attempt: null };
		return null;
	}
	const run = /^(\d{1,20})(?:[/:-](\d+))?$/.exec(value);
	if (run) {
		const runId = Number(run[1]);
		const exists = await db.query.abhashCiJob.findFirst({
			where: and(
				eq(abhashCiJob.organizationId, organizationId),
				eq(abhashCiJob.runId, runId),
			),
			columns: { id: true },
		});
		if (exists) return { runId, attempt: run[2] ? Number(run[2]) : null };
		const byJob = await db.query.abhashCiJob.findFirst({
			where: and(
				eq(abhashCiJob.organizationId, organizationId),
				eq(abhashCiJob.jobId, runId),
			),
			columns: { id: true, runId: true, runAttempt: true },
		});
		return byJob
			? { runId: byJob.runId, attempt: byJob.runAttempt, jobId: byJob.id }
			: null;
	}
	const row = await db.query.abhashCiJob.findFirst({
		where: and(
			eq(abhashCiJob.organizationId, organizationId),
			eq(abhashCiJob.id, value),
		),
		columns: { id: true, runId: true, runAttempt: true },
	});
	return row
		? { runId: row.runId, attempt: row.runAttempt, jobId: row.id }
		: null;
};

const isFailed = (row: Pick<CiJobRow, "conclusion">) =>
	!!row.conclusion && FAILED_CONCLUSIONS.has(row.conclusion);

/** The failure card, worked out again from the stored log when it is old. */
export const freshFailure = async (row: CiJobRow) => {
	if (!isFailed(row) && row.conclusion !== "cancelled") return row.failure;
	if (!failureIsStale(row.failure)) return row.failure;
	const log = await readJobLogText(row);
	if (log === null) return row.failure;
	const failure = diagnoseFailure({
		conclusion: row.conclusion,
		steps: row.steps,
		log,
		runnerKind: row.runnerKind,
		runner: runnerSizeOf(
			row.labels,
			(await getCiSettings(row.organizationId).catch(() => null))?.memoryGb ??
				4,
		),
	});
	await db
		.update(abhashCiJob)
		.set({ failure })
		.where(eq(abhashCiJob.id, row.id));
	return failure;
};

const shared = globalThis as unknown as {
	__abhashCiStepsAt?: Map<number, number>;
	__abhashCiSpecs?: Map<string, WorkflowJobSpec[] | null>;
};
shared.__abhashCiStepsAt ??= new Map();
shared.__abhashCiSpecs ??= new Map();
const stepsAt = shared.__abhashCiStepsAt;
const specCache = shared.__abhashCiSpecs;
const STEPS_EVERY_MS = 4_000;

/** Webhooks carry steps only when a job starts; a running job is asked again. */
const refreshRunningSteps = async (rows: CiJobRow[]) => {
	const now = Date.now();
	const running = rows.filter(
		(r) =>
			r.status === "in_progress" &&
			now - (stepsAt.get(r.jobId) ?? 0) > STEPS_EVERY_MS,
	);
	if (running.length === 0) return rows;
	const provider = await providerFor(running[0]?.githubId ?? null);
	if (!provider) return rows;
	const [owner = "", name = ""] = (running[0]?.repo ?? "").split("/");
	const updated = new Map<string, CiJobRow>();
	await Promise.all(
		running.map(async (row) => {
			stepsAt.set(row.jobId, now);
			const info = await workflowJobInfo(
				provider,
				owner,
				name,
				row.jobId,
			).catch(() => null);
			if (!info || info.steps.length === 0) return;
			await db
				.update(abhashCiJob)
				.set({ steps: info.steps })
				.where(
					and(
						eq(abhashCiJob.id, row.id),
						eq(abhashCiJob.status, "in_progress"),
					),
				);
			updated.set(row.id, { ...row, steps: info.steps });
		}),
	);
	if (stepsAt.size > 2000) stepsAt.clear();
	return rows.map((r) => updated.get(r.id) ?? r);
};

/** The workflow file's jobs for a run, read once per run. */
const specsFor = async (row: CiJobRow): Promise<WorkflowJobSpec[] | null> => {
	const key = `${row.repoKey}@${row.runId}`;
	if (specCache.has(key)) return specCache.get(key) ?? null;
	let specs: WorkflowJobSpec[] | null = null;
	try {
		const provider = await providerFor(row.githubId);
		if (provider) {
			const [owner = "", name = ""] = row.repo.split("/");
			const run = await workflowRunInfo(provider, owner, name, row.runId);
			if (run.path?.startsWith(".github/workflows/")) {
				const text = await readRepoFile(
					provider,
					owner,
					name,
					run.path,
					run.headSha,
				);
				specs = text ? parseWorkflowJobs(text) : null;
			}
		}
	} catch {
		specs = null;
	}
	if (specCache.size > 500) specCache.clear();
	specCache.set(key, specs);
	return specs;
};

const ms = (value: Date | string | null | undefined) =>
	value ? new Date(value).getTime() : null;

export type RunOutcome =
	"passed" | "failed" | "running" | "queued" | "cancelled";

const outcomeOf = (
	rows: Pick<CiJobRow, "status" | "conclusion">[],
): RunOutcome => {
	if (rows.some(isFailed)) return "failed";
	if (rows.some((r) => r.status === "in_progress")) return "running";
	if (rows.some((r) => r.status !== "completed")) return "queued";
	if (rows.some((r) => r.conclusion === "cancelled")) return "cancelled";
	return "passed";
};

/**
 * A workflow run with its jobs, their steps, failure cards and the job
 * graph. `ref` is anything resolveRunRef understands.
 */
export const getCiRunView = async (organizationId: string, ref: string) => {
	const found = await resolveRunRef(organizationId, ref);
	if (!found) return null;
	let rows = await db.query.abhashCiJob.findMany({
		where: and(
			eq(abhashCiJob.organizationId, organizationId),
			eq(abhashCiJob.runId, found.runId),
		),
		orderBy: [desc(abhashCiJob.runAttempt), abhashCiJob.createdAt],
	});
	if (rows.length === 0) return null;
	const attempts = [...new Set(rows.map((r) => r.runAttempt))].sort(
		(a, b) => a - b,
	);
	const attempt =
		found.attempt && attempts.includes(found.attempt)
			? found.attempt
			: (attempts.at(-1) ?? 1);
	rows = rows.filter((r) => r.runAttempt === attempt);
	rows = await refreshRunningSteps(rows);
	const first = rows[0] as CiJobRow;
	const [numbers, queue] = await Promise.all([
		runNumbers(organizationId, [first.repoKey]),
		rows.some((r) => r.status !== "completed")
			? listCiJobs(organizationId)
			: Promise.resolve([] as CiJob[]),
	]);
	const queueOf = new Map(queue.map((j) => [j.id, j]));
	const jobs = await Promise.all(
		rows.map(async (row) => {
			const { logPath: _p, organizationId: _o, ...rest } = row;
			const q = queueOf.get(String(row.jobId)) ?? null;
			return {
				...rest,
				failure: await freshFailure(row).catch(() => row.failure),
				queue: q ? { status: q.status, reason: q.reason } : null,
				stuck: stuckState(row, q),
			};
		}),
	);
	const graph =
		rows.length > 1
			? buildRunGraph(
					rows.map((r) => ({
						id: r.id,
						name: r.jobName,
						createdAt: r.createdAt,
						startedAt: r.startedAt,
						completedAt: r.completedAt,
					})),
					await specsFor(first),
				)
			: null;
	const started = rows
		.map((r) => ms(r.startedAt))
		.filter((v): v is number => v !== null);
	const created = Math.min(...rows.map((r) => ms(r.createdAt) ?? Date.now()));
	const done = rows.every((r) => r.status === "completed");
	const finished = done
		? Math.max(...rows.map((r) => ms(r.completedAt) ?? 0))
		: null;
	const number = numbers.get(first.repoKey)?.get(first.runId) ?? null;
	return {
		runId: first.runId,
		attempt,
		attempts,
		number,
		label: runLabel(first.repo, number),
		repo: first.repo,
		workflowName: first.workflowName,
		branch: first.branch,
		headSha: first.headSha,
		event: first.event,
		prNumber: first.prNumber,
		actor: first.actor,
		htmlUrl: first.htmlUrl?.split("/job/")[0] ?? null,
		outcome: outcomeOf(rows),
		createdAt: new Date(created).toISOString(),
		startedAt:
			started.length > 0 ? new Date(Math.min(...started)).toISOString() : null,
		completedAt: finished ? new Date(finished).toISOString() : null,
		durationSeconds:
			finished && started.length > 0
				? Math.max(0, Math.round((finished - Math.min(...started)) / 1000))
				: null,
		selectedId:
			(found.jobId && jobs.find((j) => j.id === found.jobId)?.id) ??
			jobs.find(isFailed)?.id ??
			jobs.find((j) => j.status === "in_progress")?.id ??
			jobs[0]?.id ??
			null,
		jobs,
		graph,
	};
};

export type CiRunView = NonNullable<Awaited<ReturnType<typeof getCiRunView>>>;

const TAIL = 80;

/**
 * Why a run failed, for people and agents: the card of each failed job, the
 * failing step's last lines and the same as Markdown to paste.
 */
export const ciFailureReport = async (organizationId: string, ref: string) => {
	const view = await getCiRunView(organizationId, ref);
	if (!view) return null;
	const failed = view.jobs.filter(
		(j) => isFailed(j) || (j.conclusion === "cancelled" && j.failure),
	);
	const reports = await Promise.all(
		failed.map(async (job) => {
			const row = await db.query.abhashCiJob.findFirst({
				where: eq(abhashCiJob.id, job.id),
			});
			const text = row ? await readJobLogText(row) : null;
			let tail: string[] = [];
			if (text !== null && job.failure?.failedStep) {
				const lines = parseLog(text);
				const step = job.steps.find((s) => s.name === job.failure?.failedStep);
				const section = splitLogBySteps(lines, job.steps).find(
					(s) => s.number === step?.number,
				);
				if (section && section.start >= 0)
					tail = lines
						.slice(
							Math.max(section.start, section.end + 1 - TAIL),
							section.end + 1,
						)
						.map(
							(l, i) =>
								`${Math.max(section.start, section.end + 1 - TAIL) + i + 1}: ${stripAnsi(l.text)}`,
						);
			}
			const meta: FailureMeta = {
				repo: view.repo,
				workflowName: view.workflowName,
				jobName: job.jobName,
				branch: view.branch,
				headSha: view.headSha,
				prNumber: view.prNumber,
				event: view.event,
				htmlUrl: job.htmlUrl,
				conclusion: job.conclusion,
			};
			const link = await ciJobLink(job.id).catch(() => null);
			return {
				jobId: job.id,
				githubJobId: job.jobId,
				job: job.jobName,
				conclusion: job.conclusion,
				link,
				failure: job.failure,
				failingStepLogTail: tail,
				markdown: job.failure ? failureMarkdown(meta, job.failure, link) : null,
			};
		}),
	);
	return {
		run: view.label,
		runId: view.runId,
		attempt: view.attempt,
		repo: view.repo,
		workflow: view.workflowName,
		branch: view.branch,
		commit: view.headSha,
		pr: view.prNumber,
		trigger: view.event,
		outcome: view.outcome,
		durationSeconds: view.durationSeconds,
		jobs: view.jobs.map((j) => ({
			id: j.id,
			name: j.jobName,
			status: j.status,
			conclusion: j.conclusion,
			durationSeconds: j.durationSeconds,
			steps: j.steps.map((s) => ({
				number: s.number,
				name: s.name,
				conclusion: s.conclusion ?? s.status,
				seconds:
					s.startedAt && s.completedAt
						? Math.round(
								(Date.parse(s.completedAt) - Date.parse(s.startedAt)) / 1000,
							)
						: null,
			})),
		})),
		failures: reports,
		markdown:
			reports.length > 0
				? reports
						.map((r) => r.markdown)
						.filter(Boolean)
						.join("\n\n---\n\n")
				: `${view.label} has no failed jobs (${view.outcome}).`,
	};
};

/**
 * Stops a job that is stuck or no longer wanted: asks GitHub to cancel its
 * run, removes Dokploy's runner for it, and marks it cancelled here. Each
 * part is tried on its own, so a refused GitHub call still frees the runner.
 */
export const cancelCiRun = async (
	organizationId: string,
	id: string,
	options: {
		force?: boolean;
		stopRunner?: (githubJobId: string) => Promise<boolean>;
	} = {},
) => {
	const row = await db.query.abhashCiJob.findFirst({
		where: and(
			eq(abhashCiJob.organizationId, organizationId),
			eq(abhashCiJob.id, id),
		),
	});
	if (!row) return null;
	const siblings = await db.query.abhashCiJob.findMany({
		where: and(
			eq(abhashCiJob.organizationId, organizationId),
			eq(abhashCiJob.runId, row.runId),
			eq(abhashCiJob.runAttempt, row.runAttempt),
		),
	});
	const open = siblings.filter((s) => s.status !== "completed");
	let github: "cancelled" | "refused" | "finished" | "no-connection" =
		"finished";
	if (open.length > 0) {
		const provider = await providerFor(row.githubId);
		if (!provider) github = "no-connection";
		else {
			const [owner = "", name = ""] = row.repo.split("/");
			try {
				await cancelWorkflowRun(
					provider,
					owner,
					name,
					row.runId,
					options.force,
				);
				github = "cancelled";
			} catch (error) {
				const status = (error as { status?: number }).status;
				// 409: GitHub already finished the run.
				github = status === 409 ? "finished" : "refused";
			}
		}
	}
	let runners = 0;
	for (const s of open)
		if (await options.stopRunner?.(String(s.jobId)).catch(() => false))
			runners++;
	const now = new Date();
	// GitHub may still run a job it refused to cancel; then only force marks it.
	const mark = github !== "refused" || !!options.force;
	for (const s of mark ? open : [])
		await db
			.update(abhashCiJob)
			.set({
				status: "completed",
				conclusion: "cancelled",
				completedAt: now,
				updatedAt: now,
			})
			.where(eq(abhashCiJob.id, s.id));
	return { github, runners, marked: mark ? open.length : 0 };
};
