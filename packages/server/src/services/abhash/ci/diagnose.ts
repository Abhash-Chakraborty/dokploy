import type { CiJobStep, CiRunnerKind } from "../../../db/schema/abhash-ci";
import { clip, parseLog, stripAnsi } from "./log-parse";

export * from "./failure";
export * from "./log-parse";

const NOISE =
	/(?:\b[0-9a-f]{7,40}\b|\d+(?:\.\d+)?\s?(?:ms|s|m|kb|mb|gb|%)\b|\d+)/gi;

const normalizeError = (text: string) =>
	stripAnsi(text).replace(NOISE, "#").replace(/\s+/g, " ").trim();

const ERRORISH =
	/##\[error\]|\berror\b|\bfailed\b|\bfailure\b|\bexception\b|\bfatal\b|\bpanic\b|✖|×|✗/i;

export const errorLines = (log: string): string[] =>
	parseLog(log)
		.map((l) => stripAnsi(l.text).trim())
		.filter((t) => t && ERRORISH.test(t) && !/^##\[(?:end)?group\]/.test(t));

const seconds = (step: CiJobStep) =>
	step.startedAt && step.completedAt
		? Math.max(
				0,
				Math.round(
					(Date.parse(step.completedAt) - Date.parse(step.startedAt)) / 1000,
				),
			)
		: null;

export type StepDiff = {
	name: string;
	now: string | null;
	before: string | null;
	nowSeconds: number | null;
	beforeSeconds: number | null;
	deltaSeconds: number | null;
};

export type CiCompare = {
	steps: StepDiff[];
	newErrors: string[];
};

/** What changed between a run and the last good run of the same job. */
export const compareRuns = (
	current: { steps: CiJobStep[]; log: string },
	base: { steps: CiJobStep[]; log: string },
): CiCompare => {
	const before = new Map(base.steps.map((s) => [s.name, s]));
	const steps: StepDiff[] = current.steps.map((step) => {
		const old = before.get(step.name);
		const nowSeconds = seconds(step);
		const beforeSeconds = old ? seconds(old) : null;
		return {
			name: step.name,
			now: step.conclusion ?? step.status,
			before: old ? (old.conclusion ?? old.status) : null,
			nowSeconds,
			beforeSeconds,
			deltaSeconds:
				nowSeconds !== null && beforeSeconds !== null
					? nowSeconds - beforeSeconds
					: null,
		};
	});
	const known = new Set(errorLines(base.log).map(normalizeError));
	const newErrors: string[] = [];
	const seen = new Set<string>();
	for (const line of errorLines(current.log)) {
		const key = normalizeError(line);
		if (known.has(key) || seen.has(key)) continue;
		seen.add(key);
		newErrors.push(clip(line));
		if (newErrors.length >= 40) break;
	}
	return { steps, newErrors };
};

export const runnerKindOf = (input: {
	labels: string[];
	runnerName?: string | null;
	runnerGroup?: string | null;
}): CiRunnerKind => {
	const labels = new Set(input.labels.map((l) => l.toLowerCase()));
	if (labels.has("dokploy") && labels.has("self-hosted")) return "dokploy";
	if (input.runnerName?.startsWith("dokploy-")) return "dokploy";
	if (
		input.runnerGroup === "GitHub Actions" ||
		input.runnerName?.startsWith("GitHub Actions")
	)
		return "github";
	if (labels.has("self-hosted")) return "self-hosted";
	return "github";
};

export const FAILED_CONCLUSIONS = new Set([
	"failure",
	"timed_out",
	"startup_failure",
]);

/** Failures in a row, counting from the newest conclusion. */
export const failureStreak = (conclusionsNewestFirst: (string | null)[]) => {
	let streak = 0;
	for (const conclusion of conclusionsNewestFirst) {
		if (!conclusion || !FAILED_CONCLUSIONS.has(conclusion)) break;
		streak++;
	}
	return streak;
};

/** A success is flaky when an earlier attempt of the same commit and job failed. */
export const isFlakySuccess = (
	current: { conclusion: string | null; runAttempt: number },
	earlier: { conclusion: string | null; runAttempt: number }[],
) =>
	current.conclusion === "success" &&
	earlier.some(
		(e) =>
			e.runAttempt < current.runAttempt &&
			!!e.conclusion &&
			FAILED_CONCLUSIONS.has(e.conclusion),
	);

export type LinkableService = {
	type: "application" | "compose";
	id: string;
	name: string;
	projectId: string;
	environmentId: string;
	owner: string | null;
	repository: string | null;
	branch: string | null;
};

/**
 * Services a job belongs to: those built from the same repository and
 * branch. A branch no service deploys (a feature branch, a pull request)
 * still belongs to every service of the repository.
 */
export const servicesForJob = <T extends LinkableService>(
	services: T[],
	repo: string,
	branch: string | null,
): T[] => {
	const key = repo.toLowerCase();
	const sameRepo = services.filter(
		(s) =>
			s.owner &&
			s.repository &&
			`${s.owner}/${s.repository}`.toLowerCase() === key,
	);
	const sameBranch = sameRepo.filter((s) => !!branch && s.branch === branch);
	return sameBranch.length > 0 ? sameBranch : sameRepo;
};

const quantile = (sorted: number[], q: number) => {
	if (sorted.length === 0) return null;
	const index = Math.min(
		sorted.length - 1,
		Math.max(0, Math.ceil(q * sorted.length) - 1),
	);
	return sorted[index] ?? null;
};

export const median = (values: number[]) =>
	quantile(
		[...values].sort((a, b) => a - b),
		0.5,
	);

// GitHub's list price for a Linux 2-core hosted runner, per minute.
export const GITHUB_LINUX_PER_MINUTE = 0.006;

export type InsightRow = {
	repo: string;
	workflowName: string | null;
	conclusion: string | null;
	runnerKind: string | null;
	serverName: string | null;
	completedAt: Date | string | null;
	queueSeconds: number | null;
	durationSeconds: number | null;
};

const day = (value: Date | string) =>
	(typeof value === "string" ? value : value.toISOString()).slice(0, 10);

/** Pass rate per day, timings per workflow, queue per runner and minutes per repo. */
export const summarizeRuns = (rows: InsightRow[], days: number, now: Date) => {
	const counted = rows.filter(
		(r) =>
			r.completedAt &&
			r.conclusion &&
			r.conclusion !== "skipped" &&
			r.conclusion !== "neutral",
	);
	const byDay = new Map<string, { passed: number; failed: number }>();
	for (let i = days - 1; i >= 0; i--) {
		const d = new Date(now.getTime() - i * 86_400_000);
		byDay.set(day(d), { passed: 0, failed: 0 });
	}
	for (const r of counted) {
		const bucket = byDay.get(day(r.completedAt as Date | string));
		if (!bucket) continue;
		if (r.conclusion === "success") bucket.passed++;
		else if (FAILED_CONCLUSIONS.has(r.conclusion ?? "")) bucket.failed++;
	}
	const trend = [...byDay.entries()].map(([date, v]) => ({
		day: date,
		passed: v.passed,
		failed: v.failed,
		passRate:
			v.passed + v.failed > 0
				? Math.round((v.passed / (v.passed + v.failed)) * 100)
				: null,
	}));

	const group = <K extends string>(key: (r: InsightRow) => K | null) => {
		const out = new Map<K, InsightRow[]>();
		for (const r of counted) {
			const k = key(r);
			if (k === null) continue;
			out.set(k, [...(out.get(k) ?? []), r]);
		}
		return out;
	};

	const workflows = [
		...group((r) => `${r.repo} · ${r.workflowName ?? "workflow"}`),
	]
		.map(([name, list]) => {
			const durations = list
				.map((r) => r.durationSeconds)
				.filter((v): v is number => v !== null)
				.sort((a, b) => a - b);
			const passed = list.filter((r) => r.conclusion === "success").length;
			return {
				name,
				runs: list.length,
				passRate: Math.round((passed / list.length) * 100),
				p50: quantile(durations, 0.5),
				p90: quantile(durations, 0.9),
			};
		})
		.sort((a, b) => b.runs - a.runs)
		.slice(0, 12);

	const queues = [
		...group((r) =>
			r.runnerKind === "dokploy"
				? `Dokploy · ${r.serverName ?? "unknown server"}`
				: r.runnerKind === "self-hosted"
					? "Other self-hosted"
					: "GitHub-hosted",
		),
	]
		.map(([name, list]) => {
			const waits = list
				.map((r) => r.queueSeconds)
				.filter((v): v is number => v !== null)
				.sort((a, b) => a - b);
			return {
				name,
				runs: list.length,
				p50: quantile(waits, 0.5),
				p90: quantile(waits, 0.9),
			};
		})
		.sort((a, b) => b.runs - a.runs);

	const repos = [...group((r) => r.repo)]
		.map(([repo, list]) => {
			const minutes = list.reduce(
				(sum, r) => sum + Math.ceil((r.durationSeconds ?? 0) / 60),
				0,
			);
			const selfHosted = list
				.filter((r) => r.runnerKind !== "github")
				.reduce((sum, r) => sum + Math.ceil((r.durationSeconds ?? 0) / 60), 0);
			return {
				repo,
				runs: list.length,
				minutes,
				selfHostedMinutes: selfHosted,
			};
		})
		.sort((a, b) => b.minutes - a.minutes);

	const selfHostedMinutes = repos.reduce((s, r) => s + r.selfHostedMinutes, 0);
	return {
		trend,
		workflows,
		queues,
		repos,
		totalMinutes: repos.reduce((s, r) => s + r.minutes, 0),
		selfHostedMinutes,
		// GitHub bills each job rounded up to the minute; that is what is summed.
		githubCostEstimate:
			Math.round(selfHostedMinutes * GITHUB_LINUX_PER_MINUTE * 100) / 100,
	};
};
