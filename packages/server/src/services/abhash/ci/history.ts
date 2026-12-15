import { and, desc, eq, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import { db } from "../../../db";
import {
	abhashCiJob,
	abhashSecret,
	applications,
	type CiJobRow,
	type CiJobStep,
	compose,
	github,
} from "../../../db/schema";
import { sendCiAlert } from "../../../utils/notifications/ci-failure";
import { getDokployUrl } from "../../admin";
import {
	githubApiBase,
	installationToken,
	workflowJobInfo,
	workflowRunInfo,
} from "../github/hub";
import { readSecretValue } from "../vault/secrets";
import type { WorkflowJobPayload } from "./decide";
import {
	diagnoseFailure,
	FAILED_CONCLUSIONS,
	failureStreak,
	isFlakySuccess,
	type LinkableService,
	runnerKindOf,
	runnerSizeOf,
	servicesForJob,
} from "./diagnose";
import { findCiJob, findCiJobByRunner } from "./jobs";
import {
	capLog,
	ciLogPath,
	downloadJobLog,
	readCiLog,
	redactCiLog,
	removeCiLog,
	writeCiLog,
} from "./log-store";
import { getCiInsightSettings, getCiRepo, getCiSettings } from "./settings";

const REPEAT_ALERT_AT = 3;
const RETRY_DELAY_MS = 10_000;

const toDate = (iso?: string | null) => {
	if (!iso) return null;
	const d = new Date(iso);
	return Number.isNaN(d.getTime()) ? null : d;
};

const secondsBetween = (from: Date | null, to: Date | null) =>
	from && to
		? Math.max(0, Math.round((to.getTime() - from.getTime()) / 1000))
		: null;

const splitRepo = (repo: string) => {
	const [owner = "", name = ""] = repo.split("/");
	return { owner, name };
};

const stepsFrom = (
	steps: NonNullable<WorkflowJobPayload["workflow_job"]>["steps"],
): CiJobStep[] =>
	(steps ?? []).map((s) => ({
		number: s.number,
		name: s.name,
		status: s.status,
		conclusion: s.conclusion ?? null,
		startedAt: s.started_at ?? null,
		completedAt: s.completed_at ?? null,
	}));

/** The columns a webhook event fills in; later events only add to them. */
export const rowFromPayload = (
	organizationId: string,
	githubId: string,
	payload: WorkflowJobPayload,
) => {
	const job = payload.workflow_job;
	const repo = payload.repository?.full_name;
	if (!job || !repo) return null;
	const createdAt = toDate(job.created_at) ?? new Date();
	const startedAt = toDate(job.started_at);
	const completedAt =
		payload.action === "completed"
			? (toDate(job.completed_at) ?? new Date())
			: null;
	const status =
		payload.action === "completed"
			? "completed"
			: payload.action === "in_progress"
				? "in_progress"
				: (job.status ?? payload.action);
	return {
		organizationId,
		githubId,
		repo,
		repoKey: repo.toLowerCase(),
		defaultBranch: payload.repository?.default_branch ?? null,
		workflowName: job.workflow_name ?? null,
		jobName: job.name ?? null,
		runId: job.run_id,
		runAttempt: job.run_attempt ?? 1,
		jobId: job.id,
		headSha: job.head_sha ?? null,
		branch: job.head_branch ?? null,
		actor: payload.sender?.login ?? null,
		htmlUrl: job.html_url ?? null,
		labels: job.labels ?? [],
		runnerKind: runnerKindOf({
			labels: job.labels ?? [],
			runnerName: job.runner_name,
			runnerGroup: job.runner_group_name,
		}),
		runnerName: job.runner_name || null,
		status,
		conclusion:
			payload.action === "completed" ? (job.conclusion ?? null) : null,
		createdAt,
		startedAt: startedAt && startedAt.getFullYear() > 2000 ? startedAt : null,
		completedAt,
		steps: stepsFrom(job.steps),
	};
};

type Draft = NonNullable<ReturnType<typeof rowFromPayload>>;

/** Webhooks can arrive out of order; a finished job never goes back to running. */
export const mergeRow = (existing: CiJobRow | null, next: Draft) => {
	const done = existing?.status === "completed";
	const pick = <T>(incoming: T | null, current: T | null | undefined) =>
		incoming ?? current ?? null;
	const startedAt = pick(next.startedAt, existing?.startedAt);
	const completedAt = done ? existing.completedAt : next.completedAt;
	const createdAt = existing?.createdAt ?? next.createdAt;
	return {
		...next,
		createdAt,
		status: done ? existing.status : next.status,
		conclusion: done ? existing.conclusion : next.conclusion,
		startedAt,
		completedAt,
		actor: pick(existing?.actor, next.actor),
		headSha: pick(next.headSha, existing?.headSha),
		branch: pick(next.branch, existing?.branch),
		runnerName: pick(next.runnerName, existing?.runnerName),
		runnerKind:
			next.runnerName || !existing?.runnerKind
				? next.runnerKind
				: existing.runnerKind,
		steps:
			next.steps.length > 0 && !done
				? next.steps
				: (existing?.steps ?? next.steps),
		queueSeconds: secondsBetween(createdAt, startedAt),
		durationSeconds: secondsBetween(startedAt, completedAt),
		updatedAt: new Date(),
	};
};

const shared = globalThis as unknown as {
	__abhashCiProcessing?: Set<string>;
};
shared.__abhashCiProcessing ??= new Set();
const processing = shared.__abhashCiProcessing;

/**
 * Stores what a workflow_job webhook says about a job, for any runner. The
 * slow part (steps, log, diagnosis, alerts) runs after the webhook answers.
 */
export const recordWorkflowJob = async (
	githubId: string,
	organizationId: string,
	payload: WorkflowJobPayload,
): Promise<string | null> => {
	const draft = rowFromPayload(organizationId, githubId, payload);
	if (!draft) return null;
	const existing =
		(await db.query.abhashCiJob.findFirst({
			where: eq(abhashCiJob.jobId, draft.jobId),
		})) ?? null;
	if (existing && existing.organizationId !== organizationId) return null;
	const values = mergeRow(existing, draft);
	if (values.runnerKind === "dokploy") {
		const queued =
			(values.runnerName ? await findCiJobByRunner(values.runnerName) : null) ??
			(await findCiJob(String(values.jobId)));
		if (queued?.target) {
			Object.assign(values, {
				serverId: queued.target,
				serverName: queued.targetName,
			});
		}
	}
	let id = existing?.id;
	if (existing) {
		await db
			.update(abhashCiJob)
			.set(values)
			.where(eq(abhashCiJob.id, existing.id));
	} else {
		const [row] = await db
			.insert(abhashCiJob)
			.values(values)
			.onConflictDoUpdate({ target: abhashCiJob.jobId, set: values })
			.returning({ id: abhashCiJob.id });
		id = row?.id;
	}
	if (!id) return null;
	const finished =
		values.status === "completed" && existing?.status !== "completed";
	if (finished || !existing?.event) void processCiJob(id, finished);
	return id;
};

export const providerFor = (githubId: string | null) =>
	githubId
		? db.query.github.findFirst({
				where: eq(github.githubId, githubId),
				with: { gitProvider: true },
			})
		: Promise.resolve(undefined);

const once = async <T>(work: () => Promise<T>): Promise<T> => {
	try {
		return await work();
	} catch {
		await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
		return work();
	}
};

/** Vault values mapped to the repository's Actions secrets, to mask in its logs. */
export const repoSecretValues = async (
	organizationId: string,
	repo: string,
) => {
	const settings = await getCiRepo(organizationId, repo);
	if (settings.secrets.length === 0) return [];
	const rows = await db.query.abhashSecret.findMany({
		where: and(
			eq(abhashSecret.organizationId, organizationId),
			inArray(
				abhashSecret.id,
				settings.secrets.map((s) => s.secretId),
			),
		),
	});
	const values: string[] = [];
	for (const row of rows) {
		try {
			values.push(await readSecretValue(row));
		} catch {}
	}
	return values;
};

/** Fetches, masks and stores a job's log. Returns the stored text. */
export const storeJobLog = async (
	row: Pick<
		CiJobRow,
		| "id"
		| "organizationId"
		| "repo"
		| "jobId"
		| "githubId"
		| "headSha"
		| "jobName"
		| "htmlUrl"
	>,
	download: () => Promise<string>,
): Promise<string | null> => {
	try {
		const raw = await once(download);
		// Imported lazily: the security service imports CI settings, and a
		// static import here would make the two modules load each other.
		await import("../security/service")
			.then(({ recordCiLogLeaks }) =>
				recordCiLogLeaks({
					organizationId: row.organizationId,
					githubId: row.githubId ?? "",
					repo: row.repo,
					sha: row.headSha ?? "",
					jobName: row.jobName ?? `job ${row.jobId}`,
					jobUrl: row.htmlUrl,
					text: raw,
				}),
			)
			.catch((error) =>
				console.error(
					`[ci] leak scan of job ${row.jobId} failed: ${error instanceof Error ? error.message : String(error)}`,
				),
			);
		const secrets = await repoSecretValues(row.organizationId, row.repo);
		const text = capLog(redactCiLog(raw, secrets));
		const file = ciLogPath(row.organizationId, row.jobId);
		const size = await writeCiLog(file, text);
		await db
			.update(abhashCiJob)
			.set({ logState: "stored", logPath: file, logSize: size, logError: null })
			.where(eq(abhashCiJob.id, row.id));
		return text;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(`[ci] log of job ${row.jobId} failed: ${message}`);
		await db
			.update(abhashCiJob)
			.set({ logState: "failed", logError: message.slice(0, 300) })
			.where(eq(abhashCiJob.id, row.id));
		return null;
	}
};

const linkableServices = async (
	organizationId: string,
): Promise<LinkableService[]> => {
	const [apps, stacks] = await Promise.all([
		db.query.applications.findMany({
			where: isNotNull(applications.repository),
			columns: {
				applicationId: true,
				name: true,
				owner: true,
				repository: true,
				branch: true,
				environmentId: true,
			},
			with: { environment: { with: { project: true } } },
		}),
		db.query.compose.findMany({
			where: isNotNull(compose.repository),
			columns: {
				composeId: true,
				name: true,
				owner: true,
				repository: true,
				branch: true,
				environmentId: true,
			},
			with: { environment: { with: { project: true } } },
		}),
	]);
	return [
		...apps
			.filter((a) => a.environment.project.organizationId === organizationId)
			.map((a) => ({
				type: "application" as const,
				id: a.applicationId,
				name: a.name,
				projectId: a.environment.projectId,
				environmentId: a.environmentId,
				owner: a.owner,
				repository: a.repository,
				branch: a.branch,
			})),
		...stacks
			.filter((c) => c.environment.project.organizationId === organizationId)
			.map((c) => ({
				type: "compose" as const,
				id: c.composeId,
				name: c.name,
				projectId: c.environment.projectId,
				environmentId: c.environmentId,
				owner: c.owner,
				repository: c.repository,
				branch: c.branch,
			})),
	];
};

export { linkableServices as ciLinkableServices };

export const ciJobLink = async (id: string) =>
	`${await getDokployUrl()}/dashboard/ci/jobs/${id}`;

/**
 * Dokploy gave up starting a runner, but GitHub still has the job queued and
 * will only cancel it hours later, with no failure to report. Say so now.
 */
export const alertRunnerNeverStarted = async (
	job: {
		id: string;
		organizationId: string;
		repo: string;
		workflow?: string | null;
		name?: string | null;
		branch?: string | null;
	},
	reason: string,
) => {
	const services = servicesForJob(
		await linkableServices(job.organizationId),
		job.repo,
		job.branch ?? null,
	);
	await sendCiAlert({
		kind: "failed",
		organizationId: job.organizationId,
		projectIds: [...new Set(services.map((s) => s.projectId))],
		repo: job.repo,
		workflow: job.workflow ?? "workflow",
		job: job.name ?? "job",
		branch: job.branch ?? "unknown",
		cause: `No runner could be started, so the job stays queued on GitHub until it is cancelled: ${reason}`,
		link: await ciJobLink(job.id),
	});
};

const alertFor = async (row: CiJobRow) => {
	if (!row.conclusion || !FAILED_CONCLUSIONS.has(row.conclusion)) return;
	const services = servicesForJob(
		await linkableServices(row.organizationId),
		row.repo,
		row.branch,
	);
	const base = {
		organizationId: row.organizationId,
		projectIds: [...new Set(services.map((s) => s.projectId))],
		repo: row.repo,
		workflow: row.workflowName ?? "workflow",
		job: row.jobName ?? "job",
		branch: row.branch ?? "unknown",
		cause: row.failure
			? `${row.failure.title}${row.failure.failedStep ? ` in "${row.failure.failedStep}"` : ""}: ${row.failure.hint}`
			: "The job failed",
		link: await ciJobLink(row.id),
	};
	await sendCiAlert({ ...base, kind: "failed" });
	if (!row.branch || row.branch !== row.defaultBranch) return;
	const recent = await db.query.abhashCiJob.findMany({
		where: and(
			eq(abhashCiJob.organizationId, row.organizationId),
			eq(abhashCiJob.repoKey, row.repoKey),
			eq(abhashCiJob.branch, row.branch),
			eq(abhashCiJob.status, "completed"),
			ne(abhashCiJob.conclusion, "cancelled"),
			ne(abhashCiJob.conclusion, "skipped"),
		),
		columns: { conclusion: true, workflowName: true, jobName: true },
		orderBy: desc(abhashCiJob.completedAt),
		limit: 50,
	});
	const streak = failureStreak(
		recent
			.filter(
				(r) => r.workflowName === row.workflowName && r.jobName === row.jobName,
			)
			.map((r) => r.conclusion),
	);
	if (streak === REPEAT_ALERT_AT)
		await sendCiAlert({ ...base, kind: "repeated", streak });
};

/**
 * Fills in what the webhook doesn't carry. On completion: the steps, the
 * log, the diagnosis, the flaky mark, alerts and, if the organization
 * asked for it, an AI explanation.
 */
export const processCiJob = async (id: string, finished: boolean) => {
	const key = `${id}:${finished}`;
	if (processing.has(key)) return;
	processing.add(key);
	try {
		let row = await db.query.abhashCiJob.findFirst({
			where: eq(abhashCiJob.id, id),
		});
		if (!row) return;
		const provider = await providerFor(row.githubId);
		if (!provider) return;
		const { owner, name } = splitRepo(row.repo);
		const patch: Partial<CiJobRow> = {};
		if (!row.event) {
			const run = await workflowRunInfo(provider, owner, name, row.runId).catch(
				() => null,
			);
			if (run) {
				patch.event = run.event;
				patch.prNumber = run.prNumber;
				patch.actor = run.actor ?? row.actor;
			}
		}
		if (finished) {
			const info = await once(() =>
				workflowJobInfo(provider, owner, name, row?.jobId ?? 0),
			).catch(() => null);
			if (info) {
				if (info.steps.length > 0) patch.steps = info.steps;
				if (info.conclusion) patch.conclusion = info.conclusion;
			}
		}
		if (Object.keys(patch).length > 0) {
			await db.update(abhashCiJob).set(patch).where(eq(abhashCiJob.id, id));
			row = { ...row, ...patch };
		}
		if (!finished) return;

		const token = await installationToken(provider);
		const log = await storeJobLog(row, () =>
			downloadJobLog({
				apiUrl: githubApiBase(provider),
				token,
				repo: row?.repo ?? "",
				jobId: row?.jobId ?? 0,
			}),
		);
		const done: Partial<CiJobRow> = {};
		const failed =
			!!row.conclusion &&
			row.conclusion !== "success" &&
			row.conclusion !== "skipped" &&
			row.conclusion !== "neutral";
		if (failed)
			done.failure = diagnoseFailure({
				conclusion: row.conclusion,
				steps: row.steps,
				log: log ?? "",
				runnerKind: row.runnerKind,
				runner: runnerSizeOf(
					row.labels,
					(await getCiSettings(row.organizationId).catch(() => null))
						?.memoryGb ?? 4,
				),
			});
		if (row.conclusion === "success" && row.headSha) {
			const earlier = await db.query.abhashCiJob.findMany({
				where: and(
					eq(abhashCiJob.organizationId, row.organizationId),
					eq(abhashCiJob.repoKey, row.repoKey),
					eq(abhashCiJob.headSha, row.headSha),
					ne(abhashCiJob.id, row.id),
				),
				columns: {
					conclusion: true,
					runAttempt: true,
					runId: true,
					workflowName: true,
					jobName: true,
				},
			});
			done.flaky = isFlakySuccess(
				row,
				earlier.filter(
					(e) =>
						e.runId === row?.runId &&
						e.workflowName === row?.workflowName &&
						e.jobName === row?.jobName,
				),
			);
		}
		if (Object.keys(done).length > 0) {
			await db.update(abhashCiJob).set(done).where(eq(abhashCiJob.id, id));
			row = { ...row, ...done };
		}
		if (failed) {
			await alertFor(row).catch((error) =>
				console.error("[ci] alert failed", error),
			);
			const settings = await getCiInsightSettings(row.organizationId);
			if (settings.explainAutomatically && done.failure) {
				const { explainCiJob } = await import("./explain");
				await explainCiJob(row.organizationId, row.id).catch((error) =>
					console.error(`[ci] explaining job ${row?.jobId} failed`, error),
				);
			}
		}
	} catch (error) {
		console.error(`[ci] processing job ${id} failed`, error);
	} finally {
		processing.delete(key);
	}
};

/** Drops stored logs older than each organization keeps them. */
export const cleanupCiLogs = async (now = new Date()) => {
	const orgs = await db
		.selectDistinct({ organizationId: abhashCiJob.organizationId })
		.from(abhashCiJob)
		.where(eq(abhashCiJob.logState, "stored"));
	for (const { organizationId } of orgs) {
		const { logDays, logMaxGb } = await getCiInsightSettings(organizationId);
		const stored = await db.query.abhashCiJob.findMany({
			where: and(
				eq(abhashCiJob.organizationId, organizationId),
				eq(abhashCiJob.logState, "stored"),
			),
			columns: { id: true, logPath: true, logSize: true },
			orderBy: desc(abhashCiJob.completedAt),
		});
		for (const row of logsOverCap(stored, logMaxGb * 1024 ** 3)) {
			if (row.logPath) await removeCiLog(row.logPath).catch(() => {});
			await db
				.update(abhashCiJob)
				.set({ logState: "expired", logPath: null })
				.where(eq(abhashCiJob.id, row.id));
		}
		const cutoff = new Date(now.getTime() - logDays * 86_400_000);
		const old = await db.query.abhashCiJob.findMany({
			where: and(
				eq(abhashCiJob.organizationId, organizationId),
				eq(abhashCiJob.logState, "stored"),
				lt(abhashCiJob.completedAt, cutoff),
			),
			columns: { id: true, logPath: true },
			limit: 2000,
		});
		for (const row of old) {
			if (row.logPath) await removeCiLog(row.logPath).catch(() => {});
			await db
				.update(abhashCiJob)
				.set({ logState: "expired", logPath: null })
				.where(eq(abhashCiJob.id, row.id));
		}
	}
};

export const readJobLogText = (row: Pick<CiJobRow, "logState" | "logPath">) =>
	row.logState === "stored" && row.logPath
		? readCiLog(row.logPath)
		: Promise.resolve(null);

/** Stored logs of an organization: how many and how big. */
export const ciLogUsage = async (organizationId: string) => {
	const [row] = await db
		.select({
			files: sql<number>`count(*)::int`,
			bytes: sql<number>`coalesce(sum(${abhashCiJob.logSize}), 0)::bigint`,
		})
		.from(abhashCiJob)
		.where(
			and(
				eq(abhashCiJob.organizationId, organizationId),
				eq(abhashCiJob.logState, "stored"),
			),
		);
	return { files: Number(row?.files ?? 0), bytes: Number(row?.bytes ?? 0) };
};

/**
 * Which stored logs to drop, oldest first, so the rest fit in `maxBytes`.
 * Rows come newest first.
 */
export const logsOverCap = <T extends { logSize: number | null }>(
	newestFirst: T[],
	maxBytes: number,
): T[] => {
	let total = 0;
	const drop: T[] = [];
	for (const row of newestFirst) {
		total += row.logSize ?? 0;
		if (total > maxBytes) drop.push(row);
	}
	return drop;
};
