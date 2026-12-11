import fs from "node:fs";
import path from "node:path";
import { format } from "node:util";
import {
	filterLogLines,
	type LogFilter,
	type LogLevel,
	type LogLine,
} from "./search";

export const SERVER_LOG_FILE = "dokploy-server.log";

export type ServerLogOptions = {
	dir: string;
	/** Rotate when the current file passes this size. */
	maxBytes?: number;
	/** Rotated files kept at most, whatever their age. */
	maxFiles?: number;
	retentionDays: () => Promise<number> | number;
};

export type ServerLogState = {
	dir: string;
	file: string;
	maxBytes: number;
	maxFiles: number;
	size: number;
	retentionDays: ServerLogOptions["retentionDays"];
	timer?: NodeJS.Timeout;
};

const shared = globalThis as unknown as { __dokployServerLog?: ServerLogState };

const METHODS: [keyof Console, LogLevel][] = [
	["debug", "debug"],
	["log", "info"],
	["info", "info"],
	["warn", "warn"],
	["error", "error"],
];

const rotatedName = (file: string, index: number) => `${file}.${index}`;

export const rotateServerLog = (state: ServerLogState): void => {
	for (let index = state.maxFiles - 1; index >= 1; index--) {
		const from = index === 1 ? state.file : rotatedName(state.file, index - 1);
		if (fs.existsSync(from))
			fs.renameSync(from, rotatedName(state.file, index));
	}
	state.size = 0;
};

/** Drops rotated files older than the retention window. */
export const pruneServerLog = async (
	state: ServerLogState,
	now = Date.now(),
): Promise<void> => {
	const days = await state.retentionDays();
	const cutoff = now - days * 86_400_000;
	for (let index = 1; index <= state.maxFiles + 5; index++) {
		const file = rotatedName(state.file, index);
		try {
			if (fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { force: true });
		} catch {}
	}
};

const write = (state: ServerLogState, level: LogLevel, args: unknown[]) => {
	try {
		const line = `${JSON.stringify({
			time: new Date().toISOString(),
			level,
			msg: format(...args),
		})}\n`;
		const bytes = Buffer.byteLength(line);
		if (state.size + bytes > state.maxBytes) rotateServerLog(state);
		fs.appendFileSync(state.file, line);
		state.size += bytes;
	} catch {
		// Logging must never take the server down, e.g. on a full disk.
	}
};

/**
 * Copies everything the server prints into a JSON-lines file with a level
 * and a time, so it can be searched later. The console still prints as
 * before; this only adds the file.
 */
export const installServerLog = (
	options: ServerLogOptions,
): ServerLogState | null => {
	if (shared.__dokployServerLog) return shared.__dokployServerLog;
	try {
		fs.mkdirSync(options.dir, { recursive: true });
	} catch {
		return null;
	}
	const file = path.join(options.dir, SERVER_LOG_FILE);
	let size = 0;
	try {
		size = fs.statSync(file).size;
	} catch {}
	const state: ServerLogState = {
		dir: options.dir,
		file,
		maxBytes: options.maxBytes ?? 10 * 1024 * 1024,
		maxFiles: options.maxFiles ?? 10,
		size,
		retentionDays: options.retentionDays,
	};
	for (const [method, level] of METHODS) {
		const original = console[method] as (...args: unknown[]) => void;
		(console as unknown as Record<string, unknown>)[method] = (
			...args: unknown[]
		) => {
			original.apply(console, args);
			write(state, level, args);
		};
	}
	state.timer = setInterval(
		() => void pruneServerLog(state).catch(() => {}),
		60 * 60_000,
	);
	state.timer.unref?.();
	void pruneServerLog(state).catch(() => {});
	shared.__dokployServerLog = state;
	return state;
};

export const serverLogDir = (): string | null =>
	shared.__dokployServerLog?.dir ?? null;

export const parseServerLogLine = (raw: string): LogLine | null => {
	try {
		const parsed = JSON.parse(raw) as {
			time?: string;
			level?: string;
			msg?: string;
		};
		if (typeof parsed.msg !== "string") return null;
		const level = (["debug", "info", "warn", "error"] as const).find(
			(entry) => entry === parsed.level,
		);
		return {
			time: typeof parsed.time === "string" ? parsed.time : null,
			level: level ?? "info",
			message: parsed.msg,
		};
	} catch {
		return null;
	}
};

const READ_LIMIT_BYTES = 8 * 1024 * 1024;

/**
 * Reads the newest files first and stops once enough bytes are in, so a
 * search stays fast however much history is kept.
 */
export const readServerLog = async (
	filter: LogFilter,
	options: { dir?: string; retentionDays?: number; now?: number } = {},
): Promise<{ lines: LogLine[]; matched: number; available: boolean }> => {
	const dir = options.dir ?? serverLogDir();
	if (!dir) return { lines: [], matched: 0, available: false };
	const file = path.join(dir, SERVER_LOG_FILE);
	const files = [file];
	for (let index = 1; index <= 20; index++)
		files.push(rotatedName(file, index));
	const chunks: string[] = [];
	let total = 0;
	for (const entry of files) {
		if (total >= READ_LIMIT_BYTES) break;
		try {
			const text = await fs.promises.readFile(entry, "utf8");
			chunks.unshift(text);
			total += text.length;
		} catch {}
	}
	const retentionSince =
		options.retentionDays !== undefined
			? new Date(
					(options.now ?? Date.now()) - options.retentionDays * 86_400_000,
				)
			: null;
	const since =
		filter.since && retentionSince
			? new Date(Math.max(filter.since.getTime(), retentionSince.getTime()))
			: (filter.since ?? retentionSince);
	const lines = chunks
		.join("")
		.split("\n")
		.map(parseServerLogLine)
		.filter((line): line is LogLine => line !== null);
	return { ...filterLogLines(lines, { ...filter, since }), available: true };
};
