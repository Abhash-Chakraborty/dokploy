import {
	and,
	desc,
	eq,
	gte,
	ilike,
	inArray,
	isNotNull,
	lt,
	ne,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { db } from "../../../db";
import { abhashCiJob, type CiJobRow } from "../../../db/schema";
import {
	type CiCompare,
	compareRuns,
	FAILED_CONCLUSIONS,
	failedStepOf,
	median,
	parseLog,
	servicesForJob,
	stepLines,
	stripAnsi,
	summarizeRuns,
} from "./diagnose";
import { ciLinkableServices, readJobLogText } from "./history";
import { type CiJob, listCiJobs } from "./jobs";
import { splitLogBySteps } from "./log-parse";
import { runLabel, runNumbers, stuckState } from "./run";

export type CiRunFilters = {
	repo?: string;
	branch?: string;
	workflow?: string;
	status?: "passed" | "failed" | "running" | "queued" | "cancelled";
	runnerKind?: "dokploy" | "github" | "self-hosted";
	q?: string;
};

const filterWhere = (organizationId: string, f: CiRunFilters) => {
	const parts: (SQL | undefined)[] = [
		eq(abhashCiJob.organizationId, organizationId),
	];
	if (f.repo) parts.push(eq(abhashCiJob.repoKey, f.repo.toLowerCase()));
	if (f.branch) parts.push(eq(abhashCiJob.branch, f.branch));
	if (f.workflow) parts.push(eq(abhashCiJob.workflowName, f.workflow));
	if (f.runnerKind) parts.push(eq(abhashCiJob.runnerKind, f.runnerKind));
	const text = f.q?.trim().replace(/[%_\\]/g, "");
	if (text) {
		const like = `%${text}%`;
		parts.push(
			or(
				ilike(abhashCiJob.repo, like),
				ilike(abhashCiJob.workflowName, like),
				ilike(abhashCiJob.jobName, like),
				ilike(abhashCiJob.branch, like),
				ilike(abhashCiJob.headSha, like),
				ilike(abhashCiJob.actor, like),
			),
		);
	}
	switch (f.status) {
		case "passed":
			parts.push(eq(abhashCiJob.conclusion, "success"));
			break;
		case "failed":
			parts.push(inArray(abhashCiJob.conclusion, [...FAILED_CONCLUSIONS]));
			break;
		case "cancelled":
			parts.push(eq(abhashCiJob.conclusion, "cancelled"));
			break;
		case "running":
			parts.push(eq(abhashCiJob.status, "in_progress"));
			break;
		case "queued":
			parts.push(inArray(abhashCiJob.status, ["queued", "waiting"]));
			break;
	}
	return and(...parts);
};

const LIST_COLUMNS = {
	id: true,
	repo: true,
	repoKey: true,
	workflowName: true,
	jobName: true,
	runId: true,
	runAttempt: true,
	jobId: true,
	headSha: true,
	branch: true,
	event: true,
	prNumber: true,
	actor: true,
	htmlUrl: true,
	runnerKind: true,
	serverName: true,
	status: true,
	conclusion: true,
	createdAt: true,
	startedAt: true,
	completedAt: true,
	queueSeconds: true,
	durationSeconds: true,
	flaky: true,
	steps: true,
} as const;

type ListRow = { [K in keyof typeof LIST_COLUMNS]: CiJobRow[K] };

/**
 * What a list row shows beyond the job itself: the run's number, step
 * progress, the failed step and whether it is stuck. Steps are dropped to
 * keep the list light.
 */
const decorate = async (organizationId: string, rows: ListRow[]) => {
	const numbers = await runNumbers(
		organizationId,
		rows.map((r) => r.repoKey),
	);
	const queue = rows.some((r) => r.status !== "completed")
		? new Map((await listCiJobs(organizationId)).map((j) => [j.id, j]))
		: new Map<string, CiJob>();
	return rows.map(({ steps, repoKey, ...row }) => {
		const number = numbers.get(repoKey)?.get(row.runId) ?? null;
		const failed = failedStepOf(steps);
		return {
			...row,
			number,
			label: runLabel(row.repo, number),
			progress: {
				done: steps.filter((s) => s.status === "completed").length,
				total: steps.length,
				current: steps.find((s) => s.status === "in_progress")?.name ?? null,
			},
			failedStep:
				row.conclusion && row.conclusion !== "success"
					? (failed?.name ?? null)
					: null,
			stuck: stuckState(row, queue.get(String(row.jobId)) ?? null),
		};
	});
};

export const listCiRuns = async (
	organizationId: string,
	filters: CiRunFilters,
	page: { limit: number; before?: string },
) => {
	const before = page.before ? new Date(page.before) : null;
	const rows = await db.query.abhashCiJob.findMany({
		where: and(
			filterWhere(organizationId, filters),
			before ? lt(abhashCiJob.createdAt, before) : undefined,
		),
		columns: LIST_COLUMNS,
		orderBy: desc(abhashCiJob.createdAt),
		limit: page.limit,
	});
	return decorate(organizationId, rows);
};

export type CiRunSummary = Awaited<ReturnType<typeof listCiRuns>>[number];

/** Choices for the filters: what this organization has actually run. */
export const ciRunFacets = async (organizationId: string) => {
	const since = new Date(Date.now() - 90 * 86_400_000);
	const rows = await db
		.selectDistinct({
			repo: abhashCiJob.repo,
			branch: abhashCiJob.branch,
			workflow: abhashCiJob.workflowName,
		})
		.from(abhashCiJob)
		.where(
			and(
				eq(abhashCiJob.organizationId, organizationId),
				gte(abhashCiJob.createdAt, since),
			),
		)
		.limit(2000);
	const uniq = (values: (string | null)[]) =>
		[...new Set(values.filter((v): v is string => !!v))].sort();
	return {
		repos: uniq(rows.map((r) => r.repo)),
		branches: uniq(rows.map((r) => r.branch)),
		workflows: uniq(rows.map((r) => r.workflow)),
	};
};

export const ciRunStats = async (
	organizationId: string,
	filters: CiRunFilters,
) => {
	const now = Date.now();
	const startOfDay = new Date(now);
	startOfDay.setHours(0, 0, 0, 0);
	const week = new Date(now - 7 * 86_400_000);
	const rows = await db.query.abhashCiJob.findMany({
		where: and(
			filterWhere(organizationId, { ...filters, status: undefined }),
			gte(abhashCiJob.createdAt, week),
		),
		columns: {
			createdAt: true,
			conclusion: true,
			status: true,
			queueSeconds: true,
			durationSeconds: true,
		},
		limit: 20_000,
	});
	const finished = rows.filter(
		(r) =>
			r.conclusion === "success" ||
			(r.conclusion && FAILED_CONCLUSIONS.has(r.conclusion)),
	);
	const passed = finished.filter((r) => r.conclusion === "success").length;
	return {
		today: rows.filter((r) => r.createdAt >= startOfDay).length,
		failedToday: rows.filter(
			(r) =>
				r.createdAt >= startOfDay &&
				!!r.conclusion &&
				FAILED_CONCLUSIONS.has(r.conclusion),
		).length,
		running: rows.filter((r) => r.status === "in_progress").length,
		passRate7d:
			finished.length > 0 ? Math.round((passed / finished.length) * 100) : null,
		finished7d: finished.length,
		medianDuration: median(
			finished
				.map((r) => r.durationSeconds)
				.filter((v): v is number => v !== null),
		),
		medianQueue: median(
			rows.map((r) => r.queueSeconds).filter((v): v is number => v !== null),
		),
	};
};

export const findCiRun = (organizationId: string, id: string) =>
	db.query.abhashCiJob.findFirst({
		where: and(
			eq(abhashCiJob.organizationId, organizationId),
			eq(abhashCiJob.id, id),
		),
	});

/** The job with the services it belongs to and the other attempts of its run. */
export const getCiRun = async (organizationId: string, id: string) => {
	const row = await findCiRun(organizationId, id);
	if (!row) return null;
	const [services, attempts] = await Promise.all([
		ciLinkableServices(organizationId),
		db.query.abhashCiJob.findMany({
			where: and(
				eq(abhashCiJob.organizationId, organizationId),
				eq(abhashCiJob.runId, row.runId),
			),
			columns: {
				id: true,
				jobName: true,
				runAttempt: true,
				status: true,
				conclusion: true,
				durationSeconds: true,
			},
			orderBy: [abhashCiJob.runAttempt, abhashCiJob.createdAt],
		}),
	]);
	const { logPath: _path, ...rest } = row;
	return {
		...rest,
		services: servicesForJob(services, row.repo, row.branch).map((s) => ({
			type: s.type,
			id: s.id,
			name: s.name,
			projectId: s.projectId,
			environmentId: s.environmentId,
		})),
		attempts,
	};
};

const MAX_LINES = 100_000;

export type CiLogQuery = {
	mode: "all" | "tail" | "failed-step" | "step";
	/** The step's number, for mode "step". */
	step?: number;
	lines?: number;
	grep?: string;
};

/** Log lines without GitHub's timestamps; ANSI colours are kept for the viewer. */
export const ciRunLog = async (
	organizationId: string,
	id: string,
	query: CiLogQuery,
) => {
	const row = await findCiRun(organizationId, id);
	if (!row) return null;
	const text = await readJobLogText(row);
	if (text === null)
		return {
			state: row.logState,
			error: row.logError,
			lines: [] as { n: number; text: string }[],
			total: 0,
			truncated: false,
			sections: [] as {
				number: number;
				name: string;
				from: number;
				to: number;
			}[],
		};
	let parsed = parseLog(text).map((l, i) => ({ ...l, n: i + 1 }));
	const total = parsed.length;
	// Line numbers of each step's first and last line, so the viewer can
	// fold the log by step.
	const sections = splitLogBySteps(parsed, row.steps)
		.filter((s) => s.start >= 0)
		.map((s) => ({
			number: s.number,
			name: s.name,
			from: s.start + 1,
			to: s.end + 1,
		}));
	if (query.mode === "step") {
		const section = sections.find((s) => s.number === query.step);
		parsed = section ? parsed.slice(section.from - 1, section.to) : [];
	}
	if (query.mode === "failed-step") {
		const step = failedStepOf(row.steps);
		const section = step ? stepLines(parsed, step) : [];
		if (section.length > 0) parsed = section as typeof parsed;
	}
	if (query.grep) {
		const needle = query.grep.toLowerCase();
		parsed = parsed.filter((l) =>
			stripAnsi(l.text).toLowerCase().includes(needle),
		);
	}
	const limit = Math.min(query.lines ?? MAX_LINES, MAX_LINES);
	const kept = parsed.slice(-limit);
	return {
		state: row.logState,
		error: row.logError,
		lines: kept.map((l) => ({ n: l.n, text: l.text })),
		total,
		truncated: parsed.length > limit,
		sections,
	};
};

/** Searches stored logs, newest jobs first. */
export const searchCiLogs = async (
	organizationId: string,
	input: { query: string; repo?: string; days?: number; limit?: number },
) => {
	const since = new Date(Date.now() - (input.days ?? 14) * 86_400_000);
	const rows = await db.query.abhashCiJob.findMany({
		where: and(
			eq(abhashCiJob.organizationId, organizationId),
			eq(abhashCiJob.logState, "stored"),
			gte(abhashCiJob.createdAt, since),
			input.repo
				? eq(abhashCiJob.repoKey, input.repo.toLowerCase())
				: undefined,
		),
		orderBy: desc(abhashCiJob.createdAt),
		limit: 200,
	});
	const needle = input.query.toLowerCase();
	const limit = input.limit ?? 50;
	const hits: {
		id: string;
		repo: string;
		workflowName: string | null;
		jobName: string | null;
		branch: string | null;
		conclusion: string | null;
		createdAt: Date;
		line: number;
		text: string;
	}[] = [];
	for (const row of rows) {
		const text = await readJobLogText(row);
		if (!text) continue;
		const lines = parseLog(text);
		for (let i = 0; i < lines.length; i++) {
			const plain = stripAnsi(lines[i]?.text ?? "");
			if (!plain.toLowerCase().includes(needle)) continue;
			hits.push({
				id: row.id,
				repo: row.repo,
				workflowName: row.workflowName,
				jobName: row.jobName,
				branch: row.branch,
				conclusion: row.conclusion,
				createdAt: row.createdAt,
				line: i + 1,
				text: plain.slice(0, 400),
			});
			if (hits.length >= limit) return hits;
		}
	}
	return hits;
};

/**
 * The last good run of the same job: same repository, workflow and job, on
 * the same branch, or on the default branch when this branch never passed.
 */
export const lastPassFor = async (row: CiJobRow) => {
	const same = (branch: string) =>
		db.query.abhashCiJob.findFirst({
			where: and(
				eq(abhashCiJob.organizationId, row.organizationId),
				eq(abhashCiJob.repoKey, row.repoKey),
				row.workflowName
					? eq(abhashCiJob.workflowName, row.workflowName)
					: undefined,
				row.jobName ? eq(abhashCiJob.jobName, row.jobName) : undefined,
				eq(abhashCiJob.branch, branch),
				eq(abhashCiJob.conclusion, "success"),
				ne(abhashCiJob.id, row.id),
				row.completedAt
					? lt(abhashCiJob.completedAt, row.completedAt)
					: undefined,
			),
			orderBy: desc(abhashCiJob.completedAt),
		});
	const onBranch = row.branch ? await same(row.branch) : undefined;
	if (onBranch) return onBranch;
	return row.defaultBranch && row.defaultBranch !== row.branch
		? same(row.defaultBranch)
		: undefined;
};

export const compareCiRun = async (
	organizationId: string,
	id: string,
): Promise<
	| (CiCompare & {
			base: {
				id: string;
				branch: string | null;
				headSha: string | null;
				completedAt: Date | null;
				durationSeconds: number | null;
			};
	  })
	| null
> => {
	const row = await findCiRun(organizationId, id);
	if (!row) return null;
	const base = await lastPassFor(row);
	if (!base) return null;
	const [now, before] = await Promise.all([
		readJobLogText(row),
		readJobLogText(base),
	]);
	return {
		...compareRuns(
			{ steps: row.steps, log: now ?? "" },
			{ steps: base.steps, log: before ?? "" },
		),
		base: {
			id: base.id,
			branch: base.branch,
			headSha: base.headSha,
			completedAt: base.completedAt,
			durationSeconds: base.durationSeconds,
		},
	};
};

const recentFor = async (
	organizationId: string,
	repoKeys: string[],
	branch: string | null,
	limit: number,
) =>
	repoKeys.length === 0
		? []
		: db.query.abhashCiJob
				.findMany({
					where: and(
						eq(abhashCiJob.organizationId, organizationId),
						inArray(abhashCiJob.repoKey, repoKeys),
						branch ? eq(abhashCiJob.branch, branch) : undefined,
					),
					columns: LIST_COLUMNS,
					orderBy: desc(abhashCiJob.createdAt),
					limit,
				})
				.then((rows) => decorate(organizationId, rows));

const passRate = (rows: { conclusion: string | null }[]) => {
	const finished = rows.filter(
		(r) =>
			r.conclusion === "success" ||
			(r.conclusion && FAILED_CONCLUSIONS.has(r.conclusion)),
	);
	return finished.length > 0
		? Math.round(
				(finished.filter((r) => r.conclusion === "success").length /
					finished.length) *
					100,
			)
		: null;
};

/** Runs for a service's repository and branch. */
export const ciForService = async (
	organizationId: string,
	type: "application" | "compose",
	serviceId: string,
) => {
	const service = (await ciLinkableServices(organizationId)).find(
		(s) => s.type === type && s.id === serviceId,
	);
	if (!service?.owner || !service.repository) return null;
	const repo = `${service.owner}/${service.repository}`;
	const runs = await recentFor(
		organizationId,
		[repo.toLowerCase()],
		service.branch,
		30,
	);
	return { repo, branch: service.branch, passRate: passRate(runs), runs };
};

/** Each workflow of the project's repositories, failing ones first. */
export const ciForProject = async (
	organizationId: string,
	projectId: string,
) => {
	const services = (await ciLinkableServices(organizationId)).filter(
		(s) => s.projectId === projectId && s.owner && s.repository,
	);
	const repoKeys = [
		...new Set(services.map((s) => `${s.owner}/${s.repository}`.toLowerCase())),
	];
	const runs = await recentFor(organizationId, repoKeys, null, 400);
	const groups = new Map<string, CiRunSummary[]>();
	for (const run of runs) {
		const key = `${run.repo.toLowerCase()}|${run.workflowName ?? ""}|${run.jobName ?? ""}`;
		groups.set(key, [...(groups.get(key) ?? []), run]);
	}
	const workflows = [...groups.values()].map((list) => {
		const latest = list[0] as CiRunSummary;
		const finished = list.filter((r) => r.status === "completed");
		const last = finished[0] ?? latest;
		return {
			repo: latest.repo,
			workflowName: latest.workflowName,
			jobName: latest.jobName,
			latest,
			failing: !!last.conclusion && FAILED_CONCLUSIONS.has(last.conclusion),
			passRate: passRate(list),
			runs: list.length,
		};
	});
	workflows.sort(
		(a, b) =>
			Number(b.failing) - Number(a.failing) ||
			b.latest.createdAt.getTime() - a.latest.createdAt.getTime(),
	);
	return {
		repos: repoKeys.length,
		failing: workflows.filter((w) => w.failing).length,
		passRate: passRate(runs),
		workflows: workflows.slice(0, 12),
	};
};

export const ciInsights = async (organizationId: string, days: number) => {
	const since = new Date(Date.now() - days * 86_400_000);
	const rows = await db.query.abhashCiJob.findMany({
		where: and(
			eq(abhashCiJob.organizationId, organizationId),
			gte(abhashCiJob.completedAt, since),
			isNotNull(abhashCiJob.completedAt),
		),
		columns: {
			repo: true,
			workflowName: true,
			conclusion: true,
			runnerKind: true,
			serverName: true,
			completedAt: true,
			queueSeconds: true,
			durationSeconds: true,
		},
		limit: 50_000,
	});
	const flaky = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(abhashCiJob)
		.where(
			and(
				eq(abhashCiJob.organizationId, organizationId),
				eq(abhashCiJob.flaky, true),
				gte(abhashCiJob.completedAt, since),
			),
		);
	return {
		days,
		runs: rows.length,
		flaky: flaky[0]?.count ?? 0,
		...summarizeRuns(rows, days, new Date()),
	};
};
