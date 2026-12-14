import type {
	CiCause,
	CiFailure,
	CiFailureCategory,
	CiJobStep,
	CiProblem,
	CiRunnerKind,
} from "../../../db/schema/abhash-ci";
import {
	annotationsOf,
	clip,
	failedStepOf,
	type LogLine,
	parseLog,
	splitLogBySteps,
	stepLines,
	stripAnsi,
} from "./log-parse";
import { SIZE_LABELS } from "./sizes";

/** The memory a Dokploy runner had, from the job's size label or the default. */
export const runnerSizeOf = (
	labels: string[] | null | undefined,
	defaultMemoryGb: number,
): { memoryGb: number; label: string | null } => {
	const label =
		(labels ?? []).map((l) => l.toLowerCase()).find((l) => l in SIZE_LABELS) ??
		null;
	return {
		memoryGb: label
			? (SIZE_LABELS[label]?.memoryGb ?? defaultMemoryGb)
			: defaultMemoryGb,
		label,
	};
};

/** Bumped when the card gains fields, so older cards are worked out again. */
export const FAILURE_VERSION = 2;

const TAIL_LINES = 80;
const CONTEXT_BEFORE = 3;
const CONTEXT_LINES = 20;

type Cause = CiCause & { category: CiFailureCategory };

type Scope = {
	/** Indexes into the parsed log. */
	index: number[];
	/** Text without colours or a task runner's line prefix. */
	text: string[];
	/** Where the step's own lines start, after its `Run` header group. */
	body: number;
	command: string | null;
};

type Context = {
	conclusion: string | null;
	runnerKind: CiRunnerKind | null;
	runner: { memoryGb: number; label: string | null } | null;
	scope: Scope;
	all: string[];
	annotations: string[];
	haystack: string[];
};

const uniq = (values: string[], max = 4) =>
	[...new Set(values.map((v) => clip(v.trim())).filter(Boolean))].slice(0, max);

const hits = (pool: string[], patterns: RegExp[]) =>
	pool.filter((t) => patterns.some((p) => p.test(t)));

/**
 * Turborepo, pnpm -r and similar prefix every line with the task name
 * ("web test: "). When most of a step's lines share one, it is dropped so
 * line-anchored patterns still match.
 */
const taskPrefix = (texts: string[]): string | null => {
	const counts = new Map<string, number>();
	for (const t of texts) {
		const m = /^([\w@./-]+(?:[ :][\w@./-]+)?: )/.exec(t);
		if (m?.[1]) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
	}
	let best: [string, number] | null = null;
	for (const entry of counts) if (!best || entry[1] > best[1]) best = entry;
	return best && best[1] >= 5 && best[1] >= texts.length * 0.3 ? best[0] : null;
};

const scopeOf = (lines: LogLine[], steps: CiJobStep[]): Scope => {
	const failed = failedStepOf(steps);
	let index: number[] = [];
	if (failed) {
		const section = splitLogBySteps(lines, steps).find(
			(s) => s.number === failed.number,
		);
		if (section && section.start >= 0)
			for (let i = section.start; i <= section.end; i++) index.push(i);
		if (index.length === 0) {
			const byTime = new Set(stepLines(lines, failed));
			index = lines.flatMap((l, i) => (byTime.has(l) ? [i] : []));
		}
	}
	if (index.length === 0) index = lines.map((_, i) => i);
	const raw = index.map((i) => stripAnsi(lines[i]?.text ?? ""));
	const prefix = taskPrefix(raw);
	const text = raw.map((t) =>
		prefix && t.startsWith(prefix) ? t.slice(prefix.length) : t,
	);
	let command: string | null = null;
	let body = 0;
	const head = /^##\[group\]Run (.+)$/.exec(text[0] ?? "");
	if (head) {
		command = clip(head[1]?.trim() ?? "", 200) || null;
		const close = text.findIndex((t) => t.startsWith("##[endgroup]"));
		if (close >= 0 && close < 300) body = close + 1;
	}
	return { index, text, body, command };
};

const IGNORE_ERROR =
	/^##\[(?:end)?group\]|Process completed with exit code|^\s*(?:\(pass\)|✓|√|PASS\b)|\b0 (?:errors?|failed|failures?|fail)\b|^\s*\d+ pass$/i;
const ERROR_LINE =
	/##\[error\]|\berror\b|\bERR!|\bFAIL(?:ED|URE)?\b|\(fail\)|✖|✗|\bpanic:|Traceback \(most recent|\bexception\b|ECONNREFUSED|ENOTFOUND|\bP\d{4}\b|\bfatal:|Killed$/i;

/** The first line in the failed step that reads like an error. */
const firstError = (scope: Scope): number | null => {
	for (let i = scope.body; i < scope.text.length; i++) {
		const t = scope.text[i] ?? "";
		if (ERROR_LINE.test(t) && !IGNORE_ERROR.test(t)) return i;
	}
	for (let i = scope.text.length - 1; i >= 0; i--)
		if ((scope.text[i] ?? "").startsWith("##[error]")) return i;
	return null;
};

const exitCodeOf = (texts: string[]): number | null => {
	for (let i = texts.length - 1; i >= 0; i--) {
		const m = /Process completed with exit code (\d+)/.exec(texts[i] ?? "");
		if (m) return Number(m[1]);
	}
	return null;
};

const PORTS: Record<string, string> = {
	"25": "SMTP",
	"587": "SMTP",
	"1025": "SMTP",
	"3306": "MySQL",
	"5432": "PostgreSQL",
	"5672": "RabbitMQ",
	"6379": "Redis",
	"8025": "Mailpit",
	"9000": "MinIO",
	"9200": "Elasticsearch",
	"11211": "Memcached",
	"27017": "MongoDB",
};

const LOCAL_HOST = /^(?:127\.\d+\.\d+\.\d+|localhost|::1|0\.0\.0\.0)$/i;

const SIDECAR_FIX = (example: string) =>
	`On Dokploy runners service containers are published on the job's Docker sidecar (DOCKER_HOST=tcp://docker:2375), not on localhost. Connect to host \`docker\` instead (for example ${example}) and keep the service under \`services:\` with a health check.`;

const LOCAL_FIX =
	"Check the service is listed under `services:` with its port mapped and a health check, so the step waits until it accepts connections.";

const serviceCause = (ctx: Context): Cause | null => {
	const pattern =
		/\bECONNREFUSED\s+\[?([\w.:-]+?)\]?:(\d+)\b|Connection refused[^\n]*?\b(localhost|127\.0\.0\.1)[:\s]+(?:port\s+)?(\d+)/i;
	const found = new Map<string, string>();
	for (const t of ctx.haystack) {
		const m = pattern.exec(t);
		if (!m) continue;
		const host = m[1] ?? m[3] ?? "";
		const port = m[2] ?? m[4] ?? "";
		const key = `${host}:${port}`;
		if (!found.has(key)) found.set(key, t);
	}
	if (found.size === 0) return null;
	const targets = [...found.keys()];
	const named = targets.map((target) => {
		const port = target.split(":").at(-1) ?? "";
		return PORTS[port] ? `${target} (${PORTS[port]})` : target;
	});
	const local = targets.some((t) => LOCAL_HOST.test(t.replace(/:\d+$/, "")));
	const port = targets[0]?.split(":").at(-1) ?? "";
	const example =
		PORTS[port] === "SMTP" || PORTS[port] === "Mailpit"
			? "SMTP_HOST=docker"
			: PORTS[port] === "Redis"
				? "REDIS_URL=redis://docker:6379"
				: `docker:${port}`;
	return {
		id: "service-unreachable",
		category: "service",
		title: "Service container not reachable",
		detail: `Nothing answered on ${named.join(", ")}.`,
		fix:
			local && ctx.runnerKind === "dokploy"
				? SIDECAR_FIX(example)
				: local
					? LOCAL_FIX
					: "Check the service is running and reachable from the runner.",
		evidence: uniq([...found.values()]),
	};
};

const PRISMA: Record<string, { title: string; fix: string }> = {
	P1000: {
		title: "Database login failed",
		fix: "The database refused the user or password. Check DATABASE_URL against the service's POSTGRES_USER and POSTGRES_PASSWORD.",
	},
	P1001: { title: "Database not reachable", fix: "" },
	P1002: { title: "Database timed out", fix: "" },
	P1003: {
		title: "Database does not exist",
		fix: "Create the database first (POSTGRES_DB on the service) or fix the name in DATABASE_URL.",
	},
	P3009: {
		title: "Migration failed",
		fix: "A migration failed earlier and blocks the rest. Fix the migration, then resolve it with `prisma migrate resolve`.",
	},
	P3018: {
		title: "Migration failed",
		fix: "A migration failed to apply. The error below names the statement; fix it and run the migration again.",
	},
};

const databaseCause = (ctx: Context): Cause | null => {
	const prisma = /\b(P1000|P1001|P1002|P1003|P3009|P3018)\b:?\s*(.*)$/;
	for (const t of ctx.haystack) {
		const m = prisma.exec(t);
		if (!m) continue;
		const code = m[1] as keyof typeof PRISMA;
		const rule = PRISMA[code];
		if (!rule) continue;
		const at = /at `?([\w.-]+):(\d+)`?/.exec(t);
		const host = at?.[1] ?? null;
		const unreachable = code === "P1001" || code === "P1002";
		const fix = unreachable
			? host && LOCAL_HOST.test(host) && ctx.runnerKind === "dokploy"
				? SIDECAR_FIX(
						`DATABASE_URL=postgres://user:pass@docker:${at?.[2] ?? "5432"}/db`,
					)
				: host && LOCAL_HOST.test(host)
					? LOCAL_FIX
					: "Check the database host in DATABASE_URL is reachable from the runner."
			: rule.fix;
		return {
			id: `prisma-${code.toLowerCase()}`,
			category: "database",
			title: rule.title,
			detail: clip(`Prisma ${code}: ${m[2] ?? ""}`.trim(), 200),
			fix,
			evidence: uniq(hits(ctx.haystack, [prisma])),
		};
	}
	const generic = [
		/could not connect to server/i,
		/connection to server at .* failed/i,
		/SQLSTATE\[HY000\] \[2002\]/,
		/Can't connect to MySQL server/i,
	];
	const found = hits(ctx.haystack, generic);
	if (found.length === 0) return null;
	return {
		id: "database-unreachable",
		category: "database",
		title: "Database not reachable",
		detail: null,
		fix:
			ctx.runnerKind === "dokploy"
				? SIDECAR_FIX("DATABASE_URL=postgres://user:pass@docker:5432/db")
				: LOCAL_FIX,
		evidence: uniq(found),
	};
};

type Rule = {
	id: string;
	category: CiFailureCategory;
	title: string;
	fix: string;
	patterns: RegExp[];
};

const rule =
	(r: Rule) =>
	(ctx: Context): Cause | null => {
		const found = hits(ctx.haystack, r.patterns);
		return found.length > 0
			? {
					id: r.id,
					category: r.category,
					title: r.title,
					detail: null,
					fix: r.fix,
					evidence: uniq(found),
				}
			: null;
	};

const smtpTls = rule({
	id: "smtp-tls",
	category: "service",
	title: "Mail server refused TLS",
	fix: "The test mail server (Mailpit, MailHog) doesn't offer STARTTLS. Turn TLS off for tests (nodemailer: secure: false, ignoreTLS: true) or enable TLS on the service.",
	patterns: [
		/Error upgrading connection with STARTTLS/i,
		/\bcode: "ETLS"/,
		/STARTTLS.*(?:not (?:supported|implemented|available))/i,
	],
});

const runnerLost = rule({
	id: "runner-lost",
	category: "runner-lost",
	title: "Runner lost",
	fix: "The runner went away mid-job. Re-run it; if it repeats, check the server's memory and load.",
	patterns: [
		/runner has received a shutdown signal/i,
		/lost communication with the server/i,
		/The hosted runner .* lost communication/i,
		/Runner .* did not connect/i,
		/The self-hosted runner .* (?:went offline|is offline)/i,
	],
});

const oomRule = rule({
	id: "oom",
	category: "oom",
	title: "Out of memory",
	fix: "The job ran out of memory. Give the runner more memory or run fewer things in parallel.",
	patterns: [
		/exit code:? 137\b/i,
		/JavaScript heap out of memory/i,
		/OOMKilled/,
		/Cannot allocate memory/i,
		/runtime: out of memory/i,
		/\bMemoryError\b/,
		/^Killed$/,
		/terminated by signal SIGKILL/i,
		/\bResourceExhausted\b/,
		/signal: killed/i,
	],
});

/** Out of memory, naming the runner's size and the bigger ones to ask for. */
const oom = (ctx: Context): Cause | null => {
	const cause = oomRule(ctx);
	if (!cause || ctx.runnerKind !== "dokploy" || !ctx.runner) return cause;
	const { memoryGb } = ctx.runner;
	const bigger = Object.entries(SIZE_LABELS)
		.filter(([, size]) => size.memoryGb > memoryGb)
		.map(([label, size]) => `${label} (${size.memoryGb} GB)`);
	return {
		...cause,
		detail: `Out of memory on the ${memoryGb} GB runner.`,
		fix:
			bigger.length > 0
				? `Out of memory at ${memoryGb} GB. Ask for a bigger runner with a runs-on label: ${bigger.join(" or ")}, e.g. runs-on: [self-hosted, dokploy, ${bigger[0]?.split(" ")[0]}]. Or lower the build's memory use (fewer parallel jobs, NODE_OPTIONS=--max-old-space-size).`
				: `Out of memory at ${memoryGb} GB, the largest runner size. Lower the build's memory use (fewer parallel jobs, NODE_OPTIONS=--max-old-space-size) or split the job.`,
	};
};

const disk = rule({
	id: "disk",
	category: "disk",
	title: "Disk full",
	fix: "The runner's disk filled up. Clean caches and build output earlier in the job, or give it more disk.",
	patterns: [
		/No space left on device/i,
		/\bENOSPC\b/,
		/disk quota exceeded/i,
		/running out of disk space/i,
	],
});

const missingInput = rule({
	id: "missing-secret",
	category: "missing-secret",
	title: "Missing secret or input",
	fix: "A secret or input the step needs is empty. Add it to the repository's Actions secrets, or map it from Vault on the CI page.",
	patterns: [
		/Input required and not supplied:?\s*\S+/i,
		/Username and password required/i,
		/Credentials could not be loaded/i,
		/(?:environment variable|env var)\s+\S+\s+is (?:not set|empty|missing)/i,
		/Missing required (?:environment variable|secret)/i,
	],
});

const auth = rule({
	id: "auth",
	category: "auth",
	title: "Access denied",
	fix: "A token or key was refused. Check the secret is current and has the permissions the step needs.",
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
});

const network = rule({
	id: "network",
	category: "network",
	title: "Network problem",
	fix: "A network call failed: DNS, a timeout or a rate limit. A re-run often works; log in to registries to raise their limits.",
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
});

const dockerBuild = rule({
	id: "docker-build",
	category: "docker-build",
	title: "Docker build failed",
	fix: "docker build failed. The Dockerfile step in the evidence exited with an error; the lines above it say why.",
	patterns: [
		/failed to solve:/i,
		/ERROR: failed to build/i,
		/executor failed running/i,
		/did not complete successfully: exit code/i,
		/COPY failed:/i,
		/failed to compute cache key/i,
	],
});

const dependencies = rule({
	id: "dependencies",
	category: "dependencies",
	title: "Dependency install failed",
	fix: "Installing dependencies failed. Check the lockfile is committed and current, and that the versions exist.",
	patterns: [
		/npm (?:ERR!|error) code (?:ERESOLVE|ETARGET|E404|ENOTFOUND|EINTEGRITY)/i,
		/ERR_PNPM_[A-Z_]+/,
		/frozen-lockfile/i,
		/lockfile had changes, but lockfile is frozen/i,
		/YN0001|YN0028/,
		/error Couldn't find package/i,
		/Could not find a version that satisfies the requirement/i,
		/No matching distribution found/i,
		/ResolutionImpossible/,
		/missing go\.sum entry/i,
		/go: .*: (?:reading|verifying) .*: (?:404|410|checksum mismatch)/i,
		/error: subprocess-exited-with-error/i,
	],
});

const timeout = (ctx: Context): Cause | null => {
	const found = hits(ctx.haystack, [
		/exceeded the maximum execution time(?: of (\d+) minutes)?/i,
		/has timed out after \d+ minutes/i,
	]);
	if (found.length === 0 && ctx.conclusion !== "timed_out") return null;
	const minutes = found
		.map((t) => /(\d+) minutes/.exec(t)?.[1])
		.find((v) => !!v);
	return {
		id: "timeout",
		category: "timeout",
		title: "Timed out",
		detail: minutes ? `The limit is ${minutes} minutes.` : null,
		fix: "The job hit its time limit. Check timeout-minutes and what the slow step waits for.",
		evidence: uniq(found),
	};
};

const concurrency = (ctx: Context): Cause | null => {
	if (ctx.conclusion !== "cancelled") return null;
	const found = hits(ctx.all, [
		/Canceling since a higher priority waiting request for .+ exists/i,
	]);
	return found.length > 0
		? {
				id: "concurrency",
				category: "cancelled",
				title: "Cancelled for a newer run",
				detail: "The workflow's concurrency group cancelled it.",
				fix: "Nothing to fix: a newer push in the same concurrency group took over. Re-run it if you need this result.",
				evidence: uniq(found),
			}
		: null;
};

const lastNumber = (texts: string[], pattern: RegExp, group = 1) => {
	for (let i = texts.length - 1; i >= 0; i--) {
		const m = pattern.exec(texts[i] ?? "");
		if (m?.[group]) return Number(m[group]);
	}
	return null;
};

/** Passed and failed counts from bun, vitest, jest, pytest, playwright or go. */
export const testCountsOf = (
	texts: string[],
): { passed: number | null; failed: number } | null => {
	const bunFail = lastNumber(texts, /^\s*(\d+) fail$/);
	if (bunFail !== null)
		return { failed: bunFail, passed: lastNumber(texts, /^\s*(\d+) pass$/) };
	const vitest = lastNumber(texts, /^\s*Tests\s+(\d+) failed/);
	if (vitest !== null)
		return {
			failed: vitest,
			passed: lastNumber(texts, /^\s*Tests\s+\d+ failed\s*\|\s*(\d+) passed/),
		};
	const jest = lastNumber(texts, /^Tests:\s+(\d+) failed/);
	if (jest !== null)
		return {
			failed: jest,
			passed: lastNumber(texts, /^Tests:\s+\d+ failed,.*?(\d+) passed/),
		};
	const pytest = lastNumber(texts, /=+ (\d+) failed\b/);
	if (pytest !== null)
		return {
			failed: pytest,
			passed: lastNumber(texts, /=+ \d+ failed, (\d+) passed/),
		};
	const playwright = lastNumber(texts, /^\s*(\d+) failed$/);
	if (playwright !== null)
		return {
			failed: playwright,
			passed: lastNumber(texts, /^\s*(\d+) passed\b/),
		};
	const go = texts.filter((t) => /^\s*--- FAIL: /.test(t)).length;
	return go > 0 ? { failed: go, passed: null } : null;
};

const TEST_SUMMARY: RegExp[] = [
	/Test Files\s+\d+ failed/i,
	/Tests:?\s+\d+ failed/i,
	/=+ .*\b\d+ failed\b.* =+/,
	/^--- FAIL: /,
	/^FAIL\s+\S+/,
	/^\s*\d+ failed$/,
	/^\s*[1-9]\d* fail$/,
	/\d+ (?:failing|tests? failed)\b/i,
];

const TEST_NAMES: { pattern: RegExp; name: (m: RegExpExecArray) => string }[] =
	[
		{
			pattern: /^\s*FAIL\s+(\S+\.(?:test|spec)\.[cm]?[jt]sx?\s+>\s+.+)$/,
			name: (m) => m[1] ?? "",
		},
		{ pattern: /^\s*●\s+(.+›.+)$/, name: (m) => m[1] ?? "" },
		{ pattern: /^FAILED\s+(\S+::\S+)/, name: (m) => m[1] ?? "" },
		{ pattern: /^\s*--- FAIL: (\S+)/, name: (m) => m[1] ?? "" },
		{
			pattern: /^\s*\(fail\)\s+(.+?)(?:\s+\[[\d.]+m?s\])?$/,
			name: (m) => m[1] ?? "",
		},
		{
			pattern: /^\s*\d+\)\s+\[[\w-]+\]\s+›\s+(.+?)(?:\s+─+)?\s*$/,
			name: (m) => m[1] ?? "",
		},
		{ pattern: /^\s*\d+\)\s+(.+):$/, name: (m) => m[1] ?? "" },
	];

const TEST_FILE = /^(?:::group::)?(\S+\.(?:test|spec)\.[cm]?[jt]sx?):$/;

/** Failing test names; bun's are prefixed with the file they ran in. */
export const testNamesOf = (texts: string[]): string[] => {
	const found = new Map<string, string>();
	let file: string | null = null;
	for (const text of texts) {
		const header = TEST_FILE.exec(text.trim());
		if (header?.[1]) {
			file = header[1];
			continue;
		}
		if (/^::endgroup::/.test(text.trim())) file = null;
		for (const { pattern, name } of TEST_NAMES) {
			const match = pattern.exec(text);
			if (!match) continue;
			const value = name(match).trim();
			if (value && !found.has(value)) {
				const bun = pattern.source.includes("\\(fail\\)");
				found.set(value, clip(bun && file ? `${file} > ${value}` : value));
			}
			break;
		}
		if (found.size >= 25) break;
	}
	return [...found.values()];
};

const WORKSPACE = /^\/home\/runner\/_work\/[^/]+\/[^/]+\//;

/** File, line and message for type checker and linter errors. */
export const problemsOf = (
	texts: string[],
): { types: CiProblem[]; lint: CiProblem[] } => {
	const types: CiProblem[] = [];
	const lint: CiProblem[] = [];
	const add = (
		list: CiProblem[],
		file: string,
		line: string | undefined,
		message: string,
	) => {
		if (list.length >= 20) return;
		list.push({
			file: file.replace(WORKSPACE, ""),
			line: line ? Number(line) : null,
			message: clip(message.trim(), 200),
		});
	};
	let eslintFile: string | null = null;
	for (const t of texts) {
		let m = /^(.+?\.[cm]?tsx?)\((\d+),\d+\): error (TS\d+: .+)$/.exec(t);
		m ??=
			/^(.+?\.(?:[cm]?tsx?|vue|svelte)):(\d+):\d+ - error (TS\d+: .+)$/.exec(t);
		m ??= /^(.+?\.py):(\d+): error: (.+)$/.exec(t);
		if (m) {
			add(types, m[1] ?? "", m[2], m[3] ?? "");
			continue;
		}
		m = /^(\S+?\.\w+):(\d+):\d+ (lint\/\S+)/.exec(t);
		m ??= /^(\S+?\.py):(\d+):\d+: ([A-Z]+\d+ .+)$/.exec(t);
		if (m) {
			add(lint, m[1] ?? "", m[2], m[3] ?? "");
			continue;
		}
		if (/^(?:\/|[\w.-]+\/)\S+\.\w+$/.test(t.trim())) {
			eslintFile = t.trim();
			continue;
		}
		m = /^\s+(\d+):\d+\s+error\s+(.+?)(?:\s{2,}([\w@/-]+))?$/.exec(t);
		if (m && eslintFile) {
			add(
				lint,
				eslintFile,
				m[1],
				m[3] ? `${m[2] ?? ""} (${m[3]})` : (m[2] ?? ""),
			);
		}
	}
	return { types, lint };
};

const TYPES: RegExp[] = [
	/error TS\d+:/,
	/Found \d+ errors? in \d+ files?/i,
	/Found \d+ errors?\./,
	/^.+\.py:\d+: error: /,
	/svelte-check found [1-9]\d* errors?/i,
];

const LINT: RegExp[] = [
	/✖ \d+ problems? \(\d+ errors?/,
	/\d+ problems? \(\d+ errors?, \d+ warnings?\)/,
	/^.+\.py:\d+:\d+: [A-Z]+\d+ /,
	/golangci-lint/i,
	/lint\/[a-z]+\/[a-zA-Z]+ /,
	/Found \d+ errors?\.$/,
	/Checked \d+ files? in .+\. Found \d+ errors?/i,
];

const runLocally = (command: string | null, what: string) =>
	command && command.length <= 80 && !command.includes("\n")
		? `Run \`${command}\` locally and fix ${what}.`
		: `Run the same command locally and fix ${what}.`;

const EMPTY_SECRET_ENV =
	/^\s{2}([A-Z][A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD|PASS|CREDENTIALS?|DSN)[A-Z0-9_]*):\s*$/;

/**
 * Names the likely causes of a failed job from its steps and log. Pure: the
 * same input always gives the same card, so it can be re-run on old logs.
 */
export const diagnoseFailure = (input: {
	conclusion: string | null;
	steps: CiJobStep[];
	log: string;
	runnerKind?: CiRunnerKind | null;
	/** The Dokploy runner's memory, to name a bigger size when it ran out. */
	runner?: { memoryGb: number; label: string | null } | null;
}): CiFailure => {
	const lines = parseLog(input.log);
	const failed = failedStepOf(input.steps);
	const scope = scopeOf(lines, input.steps);
	const all = lines.map((l) => stripAnsi(l.text));
	const annotations = annotationsOf(lines).slice(0, 20);
	const body = scope.text.slice(scope.body);
	const ctx: Context = {
		conclusion: input.conclusion,
		runnerKind: input.runnerKind ?? null,
		runner: input.runner ?? null,
		scope,
		all,
		annotations,
		haystack: [...body, ...annotations],
	};
	const tests = testNamesOf(body);
	const testCounts = testCountsOf(body);
	const { types, lint } = problemsOf(body);

	const causes: Cause[] = [];
	const push = (cause: Cause | null) => {
		if (cause && !causes.some((c) => c.id === cause.id)) causes.push(cause);
	};
	push(concurrency(ctx));
	push(runnerLost(ctx));
	if (input.conclusion !== "cancelled") push(timeout(ctx));
	push(oom(ctx));
	push(disk(ctx));
	push(databaseCause(ctx));
	push(serviceCause(ctx));
	push(smtpTls(ctx));
	push(missingInput(ctx));
	push(dependencies(ctx));
	push(dockerBuild(ctx));

	const summary = hits(body, TEST_SUMMARY);
	if (summary.length > 0 || tests.length > 0) {
		const counts = testCounts
			? [
					testCounts.passed !== null ? `${testCounts.passed} pass` : null,
					`${testCounts.failed} fail`,
				]
					.filter(Boolean)
					.join(", ")
			: null;
		push({
			id: "tests",
			category: "tests",
			title: "Tests failed",
			detail: counts,
			fix: runLocally(scope.command, "the failing tests"),
			evidence: uniq(summary.length > 0 ? summary : tests),
		});
	}
	const typeHits = hits(body, TYPES);
	if (types.length > 0 || typeHits.length > 0)
		push({
			id: "types",
			category: "types-lint",
			title: "Type errors",
			detail:
				types.length > 0
					? `${types.length}${types.length >= 20 ? "+" : ""} in ${new Set(types.map((p) => p.file)).size} file(s)`
					: null,
			fix: runLocally(scope.command, "the listed files"),
			evidence: uniq(typeHits),
		});
	const lintHits = hits(body, LINT);
	if (lint.length > 0 || (lintHits.length > 0 && types.length === 0))
		push({
			id: "lint",
			category: "types-lint",
			title: "Lint errors",
			detail:
				lint.length > 0
					? `${lint.length}${lint.length >= 20 ? "+" : ""} in ${new Set(lint.map((p) => p.file)).size} file(s)`
					: null,
			fix: runLocally(scope.command, "the listed problems"),
			evidence: uniq(lintHits),
		});
	push(auth(ctx));
	push(network(ctx));

	// An empty secret in the step's env block is only the cause when
	// nothing else explains the failure: test envs often leave them empty.
	const emptySecrets = scope.text
		.slice(0, scope.body || scope.text.length)
		.map((t) => EMPTY_SECRET_ENV.exec(t)?.[1])
		.filter((v): v is string => !!v);
	if (causes.length === 0 && emptySecrets.length > 0)
		push({
			id: "empty-secret",
			category: "missing-secret",
			title: "Missing secret or input",
			detail: `Empty in this step: ${emptySecrets.slice(0, 6).join(", ")}.`,
			fix: "A secret the step needs is empty. Add it to the repository's Actions secrets, or map it from Vault on the CI page.",
			evidence: emptySecrets.map((name) => `${name} is empty in this step`),
		});

	const exitCode = exitCodeOf(scope.text) ?? exitCodeOf(all);
	if (causes.length === 0 && exitCode === 143)
		push({
			id: "terminated",
			category: "timeout",
			title: "Terminated",
			detail: "The process got SIGTERM (exit code 143).",
			fix: "Something stopped the process: a time limit, a cancel or the runner shutting down. Re-run it and check timeout-minutes.",
			evidence: [],
		});
	if (causes.length === 0 && input.conclusion === "cancelled")
		push({
			id: "cancelled",
			category: "timeout",
			title: "Timed out or cancelled",
			detail: null,
			fix: "The job was cancelled before it finished, by a person, a newer push or a time limit.",
			evidence: [],
		});

	const at = firstError(scope);
	const context =
		at === null
			? []
			: scope.text
					.slice(
						Math.max(0, at - CONTEXT_BEFORE),
						at - CONTEXT_BEFORE + CONTEXT_LINES,
					)
					.map((text, i) => ({
						n: (scope.index[Math.max(0, at - CONTEXT_BEFORE) + i] ?? 0) + 1,
						text: clip(text, 400),
					}));
	const top: Cause = causes[0] ?? {
		id: "unknown",
		category: "unknown",
		title: "Step failed",
		detail: exitCode !== null ? `Exit code ${exitCode}.` : null,
		fix: "No known pattern matched. Read the first error and the failed step's last lines below.",
		evidence: uniq(
			[...hits(all, [/Process completed with exit code \d+/i]), ...annotations],
			3,
		),
	};
	const tail = scope.text
		.filter((t) => t !== "##[endgroup]")
		.slice(-TAIL_LINES);
	return {
		category: top.category,
		title: top.title,
		hint: top.fix,
		evidence: top.evidence.slice(0, 6),
		failedStep: failed?.name ?? null,
		tests,
		annotations,
		tail,
		version: FAILURE_VERSION,
		exitCode,
		command: scope.command,
		errorLine: at === null ? null : (scope.index[at] ?? 0) + 1,
		context,
		causes: (causes.length > 0 ? causes : [top]).map(
			({ category: _c, ...cause }) => cause,
		),
		testCounts,
		problems: [...types, ...lint].slice(0, 20),
		fix: top.fix,
	};
};

/** Whether a stored card predates the current summary and should be redone. */
export const failureIsStale = (failure: CiFailure | null | undefined) =>
	!failure || (failure.version ?? 1) < FAILURE_VERSION;

export type FailureMeta = {
	repo: string;
	workflowName: string | null;
	jobName: string | null;
	branch: string | null;
	headSha: string | null;
	prNumber: number | null;
	event: string | null;
	htmlUrl: string | null;
	conclusion: string | null;
};

/** The card as Markdown, for a pull request comment or an agent's context. */
export const failureMarkdown = (
	meta: FailureMeta,
	failure: CiFailure,
	link?: string | null,
): string => {
	const where = [meta.workflowName, meta.jobName].filter(Boolean).join(" / ");
	const facts = [
		failure.failedStep ? `step **${failure.failedStep}**` : null,
		failure.exitCode !== null && failure.exitCode !== undefined
			? `exit code ${failure.exitCode}`
			: null,
		meta.branch ? `branch \`${meta.branch}\`` : null,
		meta.prNumber ? `PR #${meta.prNumber}` : null,
		meta.headSha ? `commit ${meta.headSha.slice(0, 7)}` : null,
	].filter(Boolean);
	const causes = failure.causes ?? [
		{
			id: failure.category,
			title: failure.title,
			detail: null,
			fix: failure.hint,
			evidence: failure.evidence,
		},
	];
	const out: string[] = [
		`### CI failed: ${meta.repo} · ${where || "job"}`,
		facts.join(" · "),
		"",
	];
	causes.forEach((c, i) => {
		out.push(
			`${i === 0 ? "**Cause:**" : "**Also:**"} ${c.title}${c.detail ? `. ${c.detail}` : ""}`,
		);
	});
	if (failure.tests.length > 0) {
		out.push("", "**Failing tests:**");
		for (const t of failure.tests.slice(0, 10)) out.push(`- ${t}`);
	}
	if (failure.problems && failure.problems.length > 0) {
		out.push("", "**Problems:**");
		for (const p of failure.problems.slice(0, 10))
			out.push(`- ${p.file}${p.line ? `:${p.line}` : ""}: ${p.message}`);
	}
	out.push("", `**Suggested fix:** ${failure.fix ?? failure.hint}`);
	const context = failure.context?.length
		? failure.context.map((l) => l.text)
		: failure.tail.slice(-20);
	if (context.length > 0) {
		out.push(
			"",
			failure.errorLine
				? `First error, log line ${failure.errorLine}:`
				: "Last lines of the failed step:",
			"```text",
			...context.map((t) => t.replaceAll("```", "'''")),
			"```",
		);
	}
	if (link) out.push("", link);
	return out.join("\n");
};
