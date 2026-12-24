import { IS_CLOUD, paths } from "../../constants";
import type { LogEntry } from "../../utils/access-log/types";
import { execAsync, execAsyncRemote } from "../../utils/process/execAsync";
import { quoteForShell } from "./ssh/elevate";

export const STATUS_RANGES = [
	"info",
	"success",
	"redirect",
	"client",
	"server",
] as const;
export type StatusRange = (typeof STATUS_RANGES)[number];

export type AccessLogFilter = {
	start: Date;
	end: Date;
	host?: string;
	status?: StatusRange[];
};

export const MAX_ROWS = 1000;
/** Enough of each file for the newest rows without reading a day of traffic. */
const TAIL_BYTES = 64 * 1024 * 1024;
const TIMEOUT_SECONDS = 90;

const run = async (serverId: string | null, script: string) => {
	// Low priority: the log shares its server with the sites it describes.
	const command = `timeout ${TIMEOUT_SECONDS} nice -n 15 sh -c ${quoteForShell(script)}`;
	if (serverId) return (await execAsyncRemote(serverId, command)).stdout;
	if (IS_CLOUD) return "";
	return (await execAsync(command, { maxBuffer: 64 * 1024 * 1024 })).stdout;
};

/** Oldest first, rotated and compressed files included. */
const listFiles = (serverId: string | null, start: Date) =>
	`find ${quoteForShell(paths(!!serverId).DYNAMIC_TRAEFIK_PATH)} -maxdepth 1 -name 'access.log*' -newermt '@${Math.floor(start.getTime() / 1000)}' -printf '%T@ %p\\n' 2>/dev/null | sort -n | cut -d' ' -f2-`;

/** Plain files are opened directly, so tail can jump to the end of a big one. */
const readFiles = (
	serverId: string | null,
	start: Date,
	tailBytes: number | null,
) => {
	const packed = tailBytes ? `zcat "$f" | tail -c ${tailBytes}` : 'zcat "$f"';
	const plain = tailBytes ? `tail -c ${tailBytes} "$f"` : 'cat "$f"';
	return `${listFiles(serverId, start)} | while IFS= read -r f; do case "$f" in *.gz) ${packed};; *) ${plain};; esac; done`;
};

const daysBetween = (start: Date, end: Date) => {
	const days: string[] = [];
	const cursor = new Date(start);
	cursor.setUTCHours(0, 0, 0, 0);
	while (cursor <= end && days.length < 62) {
		days.push(cursor.toISOString().slice(0, 10));
		cursor.setUTCDate(cursor.getUTCDate() + 1);
	}
	return days;
};

const STATUS_DIGIT: Record<StatusRange, number> = {
	info: 1,
	success: 2,
	redirect: 3,
	client: 4,
	server: 5,
};

export const accessLogRowsCommand = (
	serverId: string | null,
	filter: AccessLogFilter,
	now = Date.now(),
): string => {
	const live = filter.end.getTime() > now - 10 * 60_000;
	const steps = [
		readFiles(serverId, filter.start, live ? TAIL_BYTES : null),
		`LC_ALL=C grep -E ${quoteForShell(`"StartUTC":"(${daysBetween(filter.start, filter.end).join("|")})`)}`,
	];
	// Only narrows what is sent over; the exact match happens on parsed rows.
	if (filter.host) steps.push(`grep -iF -e ${quoteForShell(filter.host)}`);
	if (filter.status?.length) {
		const digits = filter.status.map((range) => STATUS_DIGIT[range]).join("");
		steps.push(`LC_ALL=C grep -E '"DownstreamStatus":[${digits}][0-9][0-9]'`);
	}
	steps.push(`tail -n ${MAX_ROWS}`);
	return steps.join(" | ");
};

export const accessLogHoursCommand = (serverId: string | null, start: Date) =>
	[
		readFiles(serverId, start, null),
		`LC_ALL=C grep -oE '"StartUTC":"20.{11}'`,
		"cut -d'\"' -f4",
		// Not sorted first: parseHours adds up hours that come in pieces.
		"uniq -c",
	].join(" | ");

export const parseRows = (
	output: string,
	filter: AccessLogFilter,
): LogEntry[] => {
	const rows: LogEntry[] = [];
	const host = filter.host?.toLowerCase();
	for (const line of output.split("\n")) {
		if (!line.startsWith("{")) continue;
		let row: LogEntry;
		try {
			row = JSON.parse(line) as LogEntry;
		} catch {
			continue;
		}
		const time = new Date(row.StartUTC).getTime();
		if (!(time >= filter.start.getTime() && time <= filter.end.getTime())) {
			continue;
		}
		if (host && !(row.RequestHost ?? "").toLowerCase().includes(host)) continue;
		rows.push(row);
	}
	return rows.sort((a, b) => b.StartUTC.localeCompare(a.StartUTC));
};

export const parseHours = (
	output: string,
	range: { start: Date; end: Date },
): { hour: string; count: number }[] => {
	const from = new Date(range.start).setUTCMinutes(0, 0, 0);
	const counts = new Map<string, number>();
	for (const line of output.split("\n")) {
		const match = line.trim().match(/^(\d+) (\d{4}-\d{2}-\d{2}T\d{2})$/);
		if (!match) continue;
		const hour = `${match[2]}:00:00Z`;
		const time = new Date(hour).getTime();
		if (time < from || time > range.end.getTime()) continue;
		counts.set(hour, (counts.get(hour) ?? 0) + Number(match[1]));
	}
	return [...counts]
		.map(([hour, count]) => ({ hour, count }))
		.sort((a, b) => a.hour.localeCompare(b.hour));
};

const cache = new Map<string, { until: number; value: Promise<unknown> }>();

const cached = <T>(key: string, ms: number, load: () => Promise<T>) => {
	const now = Date.now();
	for (const [entry, { until }] of cache) if (until < now) cache.delete(entry);
	const hit = cache.get(key);
	if (hit) return hit.value as Promise<T>;
	const value = load();
	cache.set(key, { until: now + ms, value });
	value.catch(() => cache.delete(key));
	return value;
};

const minute = (date: Date) => Math.floor(date.getTime() / 60_000);

export const readAccessLogRows = (
	serverId: string | null,
	filter: AccessLogFilter,
) =>
	cached(
		`rows:${JSON.stringify([serverId, minute(filter.start), minute(filter.end), filter.host, filter.status])}`,
		15_000,
		async () =>
			parseRows(
				await run(serverId, accessLogRowsCommand(serverId, filter)),
				filter,
			),
	);

/** Counts every request in the range, so it is kept for a few minutes. */
export const readAccessLogHours = (
	serverId: string | null,
	range: { start: Date; end: Date },
) =>
	cached(
		`hours:${serverId}:${Math.floor(minute(range.start) / 5)}:${Math.floor(minute(range.end) / 5)}`,
		5 * 60_000,
		async () =>
			parseHours(
				await run(serverId, accessLogHoursCommand(serverId, range.start)),
				range,
			),
	);

export const isAccessLogOn = async (serverId: string | null) => {
	const file = `${paths(!!serverId).MAIN_TRAEFIK_PATH}/traefik.yml`;
	const output = await run(
		serverId,
		`grep -q '^accessLog:' ${quoteForShell(file)} 2>/dev/null && echo on || echo off`,
	);
	return output.trim() === "on";
};
