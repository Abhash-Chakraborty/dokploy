import type {
	CiFailure,
	CiFailureCategory,
	CiJobStep,
	CiRunnerKind,
} from "../../../db/schema/abhash-ci";

export type LogLine = { at: number | null; text: string };

const STAMP = /^\uFEFF?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) ?(.*)$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes start with ESC
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

export const stripAnsi = (text: string) => text.replace(ANSI, "");

/** Splits a GitHub job log into lines with their timestamps. */
export const parseLog = (log: string): LogLine[] => {
	const lines = log.split(/\r?\n/);
	if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	return lines.map((raw) => {
		const match = STAMP.exec(raw);
		if (!match) return { at: null, text: raw };
		const at = Date.parse(match[1] ?? "");
		return { at: Number.isNaN(at) ? null : at, text: match[2] ?? "" };
	});
};

/**
 * The lines a step printed. GitHub's job log has no step markers, so lines
 * are matched to the step's start and end times; those are whole seconds,
 * hence the second of slack at the end.
 */
export const stepLines = (lines: LogLine[], step: CiJobStep): LogLine[] => {
	if (!step.startedAt) return [];
	const start = Math.floor(Date.parse(step.startedAt) / 1000) * 1000;
	const end = step.completedAt
		? Math.floor(Date.parse(step.completedAt) / 1000) * 1000 + 999
		: Number.POSITIVE_INFINITY;
	if (Number.isNaN(start)) return [];
	let last: number | null = null;
	return lines.filter((line) => {
		const at = line.at ?? last;
		if (line.at !== null) last = line.at;
		return at !== null && at >= start && at <= end;
	});
};

export const failedStepOf = (steps: CiJobStep[]): CiJobStep | null =>
	steps.find((s) => s.conclusion === "failure") ??
	steps.find((s) => s.conclusion === "timed_out") ??
	steps.find((s) => s.conclusion === "cancelled") ??
	null;

const ERROR_MARK = /^##\[error\]\s?/;

export const annotationsOf = (lines: LogLine[]): string[] => [
	...new Set(
		lines
			.map((l) => stripAnsi(l.text))
			.filter((t) => ERROR_MARK.test(t))
			.map((t) => t.replace(ERROR_MARK, "").trim())
			.filter(Boolean),
	),
];

type Rule = {
	category: Exclude<CiFailureCategory, "unknown" | "tests">;
	title: string;
	hint: string;
	patterns: RegExp[];
};

const RULES: Rule[] = [
	{
		category: "runner-lost",
		title: "Runner lost",
		hint: "The runner went away mid-job. Re-run it; if it repeats, check the server's memory and load.",
		patterns: [
			/runner has received a shutdown signal/i,
			/lost communication with the server/i,
			/The hosted runner .* lost communication/i,
			/Runner .* did not connect/i,
			/The self-hosted runner .* (?:went offline|is offline)/i,
		],
	},
	{
		category: "timeout",
		title: "Timed out or cancelled",
		hint: "The job hit its time limit or was cancelled. Check timeout-minutes and what the slow step waits for.",
		patterns: [
			/exceeded the maximum execution time/i,
			/has timed out after \d+ minutes/i,
			/The operation was canceled/i,
		],
	},
	{
		category: "oom",
		title: "Out of memory",
		hint: "The job ran out of memory. Give the runner more memory or run fewer things in parallel.",
		patterns: [
			/exit code:? 137\b/i,
			/JavaScript heap out of memory/i,
			/OOMKilled/,
			/Cannot allocate memory/i,
			/runtime: out of memory/i,
			/\bMemoryError\b/,
			/^Killed$/m,
		],
	},
	{
		category: "disk",
		title: "Disk full",
		hint: "The runner's disk filled up. Clean caches and build output earlier in the job, or give it more disk.",
		patterns: [
			/No space left on device/i,
			/\bENOSPC\b/,
			/disk quota exceeded/i,
			/running out of disk space/i,
		],
	},
	{
		category: "missing-secret",
		title: "Missing secret or input",
		hint: "A secret or input the step needs is empty. Add it to the repository's Actions secrets, or map it from Vault on the CI page.",
		patterns: [
			/Input required and not supplied:?\s*\S+/i,
			/Username and password required/i,
			/Credentials could not be loaded/i,
			/(?:environment variable|env var)\s+\S+\s+is (?:not set|empty|missing)/i,
			/Missing required (?:environment variable|secret)/i,
		],
	},
	{
		category: "auth",
		title: "Access denied",
		hint: "A token or key was refused. Check the secret is current and has the permissions the step needs.",
		patterns: [
			/Bad credentials/i,
			/\b401 Unauthorized\b/i,
			/unauthorized: authentication required/i,
			/denied: requested access to the resource is denied/i,
			/Permission denied \(publickey/i,
			/Resource not accessible by integration/i,
			/fatal: Authentication failed/i,
			/npm (?:ERR!|error) code E401/i,
			/ERR_PNPM_FETCH_401/,
			/\b403 Forbidden\b/i,
		],
	},
	{
		category: "network",
		title: "Network problem",
		hint: "A network call failed: DNS, a timeout or a rate limit. A re-run often works; log in to registries to raise their limits.",
		patterns: [
			/\bETIMEDOUT\b/,
			/\bECONNRESET\b/,
			/\bEAI_AGAIN\b/,
			/getaddrinfo ENOTFOUND/,
			/Temporary failure in name resolution/i,
			/Could not resolve host/i,
			/toomanyrequests/i,
			/429 Too Many Requests/i,
			/rate limit(?:ed| exceeded)/i,
			/TLS handshake timeout/i,
			/i\/o timeout/i,
			/\b50[234] (?:Bad Gateway|Service Unavailable|Gateway Time-?out)/i,
			/Connection timed out/i,
		],
	},
	{
		category: "docker-build",
		title: "Docker build failed",
		hint: "docker build failed. The Dockerfile step in the evidence exited with an error; the lines above it say why.",
		patterns: [
			/failed to solve:/i,
			/ERROR: failed to build/i,
			/executor failed running/i,
			/did not complete successfully: exit code/i,
			/COPY failed:/i,
			/failed to compute cache key/i,
		],
	},
	{
		category: "dependencies",
		title: "Dependency install failed",
		hint: "Installing dependencies failed. Check the lockfile is committed and current, and that the versions exist.",
		patterns: [
			/npm (?:ERR!|error) code (?:ERESOLVE|ETARGET|E404|ENOTFOUND|EINTEGRITY)/i,
			/ERR_PNPM_[A-Z_]+/,
			/frozen-lockfile/i,
			/YN0001|YN0028/,
			/error Couldn't find package/i,
			/Could not find a version that satisfies the requirement/i,
			/No matching distribution found/i,
			/ResolutionImpossible/,
			/missing go\.sum entry/i,
			/go: .*: (?:reading|verifying) .*: (?:404|410|checksum mismatch)/i,
			/error: subprocess-exited-with-error/i,
		],
	},
];

const TYPES_LINT: RegExp[] = [
	/error TS\d+:/,
	/Found \d+ errors? in \d+ files?/i,
	/✖ \d+ problems? \(\d+ errors?/,
	/\d+ problems? \(\d+ errors?, \d+ warnings?\)/,
	/Found \d+ errors?\./,
	/^.+\.py:\d+: error: /m,
	/^.+\.py:\d+:\d+: [A-Z]+\d+ /m,
	/golangci-lint/i,
	/lint\/[a-z]+\/[a-zA-Z]+ /,
];

const TEST_SUMMARY: RegExp[] = [
	/Test Files\s+\d+ failed/i,
	/Tests:?\s+\d+ failed/i,
	/=+ .*\b\d+ failed\b.* =+/,
	/^--- FAIL: /m,
	/^FAIL\s+\S+/m,
	/^\s*\d+ failed$/m,
	/\d+ (?:failing|tests? failed)\b/i,
];

const TEST_NAMES: { pattern: RegExp; name: (m: RegExpExecArray) => string }[] =
	[
		{
			pattern: /^\s*FAIL\s+(\S+\.(?:test|spec)\.[cm]?[jt]sx?\s+>\s+.+)$/,
			name: (m) => m[1] ?? "",
		},
		{ pattern: /^\s*●\s+(.+›.+)$/, name: (m) => m[1] ?? "" },
		{
			pattern: /^FAILED\s+(\S+::\S+)/,
			name: (m) => m[1] ?? "",
		},
		{ pattern: /^\s*--- FAIL: (\S+)/, name: (m) => m[1] ?? "" },
		{
			pattern: /^\s*\d+\)\s+\[[\w-]+\]\s+›\s+(.+?)(?:\s+─+)?\s*$/,
			name: (m) => m[1] ?? "",
		},
		{
			pattern: /^\s*\d+\)\s+(.+):$/,
			name: (m) => m[1] ?? "",
		},
	];

const EMPTY_SECRET_ENV =
	/^\s{2}([A-Z][A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD|PASS|CREDENTIALS?|DSN)[A-Z0-9_]*):\s*$/;

const clip = (text: string) =>
	text.length > 300 ? `${text.slice(0, 297)}...` : text;

const testNames = (texts: string[]): string[] => {
	const found = new Set<string>();
	for (const text of texts) {
		for (const { pattern, name } of TEST_NAMES) {
			const match = pattern.exec(text);
			if (match) {
				const value = name(match).trim();
				if (value) found.add(clip(value));
				break;
			}
		}
		if (found.size >= 25) break;
	}
	return [...found];
};

const TAIL_LINES = 80;

/**
 * Names the likely cause of a failed job from its steps and log. Pure: the
 * same input always gives the same card, so it can be re-run on old logs.
 */
export const diagnoseFailure = (input: {
	conclusion: string | null;
	steps: CiJobStep[];
	log: string;
}): CiFailure => {
	const lines = parseLog(input.log);
	const failed = failedStepOf(input.steps);
	const section = failed ? stepLines(lines, failed) : [];
	const scope = section.length > 0 ? section : lines;
	const texts = scope.map((l) => stripAnsi(l.text));
	const all = lines.map((l) => stripAnsi(l.text));
	const tail = texts.filter((t) => t !== "##[endgroup]").slice(-TAIL_LINES);
	const annotations = annotationsOf(lines).slice(0, 20);
	const haystack = [...texts, ...annotations];
	const result = (
		category: CiFailureCategory,
		title: string,
		hint: string,
		evidence: string[],
		tests: string[] = [],
	): CiFailure => ({
		category,
		title,
		hint,
		evidence: [...new Set(evidence.map(clip))].slice(0, 6),
		failedStep: failed?.name ?? null,
		tests,
		annotations,
		tail,
	});
	const matches = (patterns: RegExp[], pool = haystack) =>
		pool.filter((t) => patterns.some((p) => p.test(t)));

	const emptySecrets = texts
		.map((t) => EMPTY_SECRET_ENV.exec(t)?.[1])
		.filter((v): v is string => !!v);

	for (const rule of RULES) {
		// A run step that failed with an empty secret in its env block: the
		// empty value is the cause, whatever the error says afterwards.
		if (rule.category === "missing-secret" && emptySecrets.length > 0) {
			return result(rule.category, rule.title, rule.hint, [
				...emptySecrets.map((name) => `${name} is empty in this step`),
				...matches(rule.patterns),
			]);
		}
		const hits = matches(rule.patterns);
		// "The operation was canceled" follows most failures that stop a job early.
		if (rule.category === "timeout" && input.conclusion !== "cancelled") {
			const real = hits.filter((t) => !/operation was canceled/i.test(t));
			if (real.length > 0)
				return result(rule.category, rule.title, rule.hint, real);
			continue;
		}
		if (hits.length > 0)
			return result(rule.category, rule.title, rule.hint, hits);
	}

	const summary = matches(TEST_SUMMARY);
	if (summary.length > 0) {
		return result(
			"tests",
			"Tests failed",
			"Tests failed. The failing tests are listed below.",
			summary,
			testNames(texts),
		);
	}
	const lint = matches(TYPES_LINT);
	if (lint.length > 0)
		return result(
			"types-lint",
			"Type or lint errors",
			"Type checks or lint found errors. Run the same command locally and fix the listed files.",
			lint,
		);
	if (input.conclusion === "cancelled")
		return result(
			"timeout",
			"Timed out or cancelled",
			"The job was cancelled before it finished, by a person, a newer push or a time limit.",
			[],
		);
	const exit = matches([/Process completed with exit code \d+/i], all);
	return result(
		"unknown",
		"Step failed",
		"No known pattern matched. Read the failed step's last lines below.",
		[...exit, ...annotations].slice(0, 3),
	);
};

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
