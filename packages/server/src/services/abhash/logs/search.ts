export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export type LogLine = {
	/** ISO time, when the line carries one. */
	time: string | null;
	level: LogLevel;
	message: string;
	/** Container, deployment or file the line came from. */
	source?: string;
};

export type LogFilter = {
	text?: string;
	/** Lowest level to keep: "warn" keeps warnings and errors. */
	level?: LogLevel;
	since?: Date | null;
	until?: Date | null;
	limit?: number;
};

const PINO_LEVELS: Record<string, LogLevel> = {
	"10": "debug",
	"20": "debug",
	"30": "info",
	"40": "warn",
	"50": "error",
	"60": "error",
};

const normalise = (value: string): LogLevel | null => {
	const lower = value.toLowerCase();
	if (PINO_LEVELS[lower]) return PINO_LEVELS[lower];
	if (
		[
			"error",
			"err",
			"fatal",
			"crit",
			"critical",
			"panic",
			"emerg",
			"alert",
		].includes(lower)
	)
		return "error";
	if (["warn", "warning"].includes(lower)) return "warn";
	if (["debug", "trace", "verbose"].includes(lower)) return "debug";
	if (["info", "notice", "log"].includes(lower)) return "info";
	return null;
};

const NAMES =
	"error|err|fatal|crit|critical|panic|warn|warning|info|notice|debug|trace";
const EXPLICIT_LEVEL = new RegExp(
	`(?:"level"\\s*:\\s*"?|\\blevel=|\\blvl=|\\[|^\\s*)(${NAMES})\\b|"level"\\s*:\\s*([1-6]0)\\b`,
	"i",
);
const ERROR_WORDS =
	/\b(error|fatal|panic|exception|traceback|failed|failure)\b|\bERR!/i;
const WARN_WORDS = /\b(warn|warning|deprecated)\b/i;

/**
 * Most logs carry no structured level, so this falls back to the words a
 * line uses. A stated level ("level":"warn", level=error, [WARN]) wins.
 */
export const detectLevel = (line: string): LogLevel => {
	const explicit = EXPLICIT_LEVEL.exec(line);
	const stated = explicit?.[1] ?? explicit?.[2];
	if (stated) {
		const level = normalise(stated);
		if (level) return level;
	}
	if (ERROR_WORDS.test(line)) return "error";
	if (WARN_WORDS.test(line)) return "warn";
	return "info";
};

const LEADING_TIME =
	/^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\s?/;

/** Splits off a leading timestamp, as `docker logs --timestamps` writes it. */
export const splitTimestamp = (
	line: string,
): { time: string | null; rest: string } => {
	const match = LEADING_TIME.exec(line);
	if (!match?.[1]) return { time: null, rest: line };
	const parsed = new Date(
		/[Zz]|[+-]\d{2}:?\d{2}$/.test(match[1]) ? match[1] : `${match[1]}Z`,
	);
	if (Number.isNaN(parsed.getTime())) return { time: null, rest: line };
	return { time: parsed.toISOString(), rest: line.slice(match[0].length) };
};

// Colour codes from build tools would otherwise break text matches.
const ANSI = new RegExp(
	`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`,
	"g",
);

export const parseLogLine = (raw: string, source?: string): LogLine => {
	const clean = raw.replace(ANSI, "").replace(/\r$/, "");
	const { time, rest } = splitTimestamp(clean);
	return { time, level: detectLevel(rest), message: rest, source };
};

const rank = (level: LogLevel) => LOG_LEVELS.indexOf(level);

export const DEFAULT_LOG_LIMIT = 500;

/**
 * Keeps the newest matching lines, in their original order. Lines without a
 * time pass the time filter: their source (a deployment) was already picked
 * by time.
 */
export const filterLogLines = (
	lines: LogLine[],
	filter: LogFilter,
): { lines: LogLine[]; matched: number } => {
	const needle = filter.text?.trim().toLowerCase() ?? "";
	const minimum = filter.level ? rank(filter.level) : 0;
	const since = filter.since?.getTime();
	const until = filter.until?.getTime();
	const limit = filter.limit ?? DEFAULT_LOG_LIMIT;
	const kept: LogLine[] = [];
	for (const line of lines) {
		if (rank(line.level) < minimum) continue;
		if (line.time && (since !== undefined || until !== undefined)) {
			const at = Date.parse(line.time);
			if (since !== undefined && at < since) continue;
			if (until !== undefined && at > until) continue;
		}
		if (needle && !line.message.toLowerCase().includes(needle)) continue;
		kept.push(line);
	}
	return { lines: kept.slice(-limit), matched: kept.length };
};

export const parseLogText = (text: string, source?: string): LogLine[] =>
	text
		.split("\n")
		.filter((line) => line.trim() !== "")
		.map((line) => parseLogLine(line, source));
