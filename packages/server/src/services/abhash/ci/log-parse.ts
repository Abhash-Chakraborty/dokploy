import type { CiJobStep } from "../../../db/schema/abhash-ci";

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

export const clip = (text: string, max = 300) =>
	text.length > max ? `${text.slice(0, max - 3)}...` : text;

/** Where one step's lines sit in a parsed log: indexes, `end` inclusive. */
export type StepSection = {
	number: number;
	name: string;
	start: number;
	end: number;
};

type StepKind = "setup" | "containers" | "post" | "stop" | "complete" | "run";

const kindOf = (name: string): StepKind => {
	if (/^Set up /i.test(name)) return "setup";
	if (name === "Initialize containers") return "containers";
	if (/^Post /.test(name)) return "post";
	if (name === "Stop containers") return "stop";
	if (name === "Complete job") return "complete";
	return "run";
};

// The first line the runner prints for each kind of step.
const STARTS: Record<StepKind, RegExp> = {
	setup: /^Current runner version/,
	containers: /^##\[group\]Checking docker version/,
	post: /^Post job cleanup\./,
	stop: /^(?:Print service container logs:|Stop and remove container:)/,
	complete:
		/^(?:Cleaning up orphan processes|Evaluate and set job outputs|Uploading runner diagnostic logs)/,
	run: /^##\[group\]Run /,
};

const second = (iso: string | null) => {
	if (!iso) return null;
	const ms = Date.parse(iso);
	return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
};

/**
 * Splits a job log into its steps. GitHub's job log has no step markers,
 * and step times are whole seconds, so several steps can share a second.
 * Lines are walked in order: a step's first line (`##[group]Run …`,
 * `Post job cleanup.` and so on) moves to the next step that has started,
 * and a timestamp past the current step's end moves on by time. Skipped
 * steps print nothing and get an empty section (`start` -1).
 */
export const splitLogBySteps = (
	lines: LogLine[],
	steps: CiJobStep[],
): StepSection[] => {
	const ordered = [...steps].sort((a, b) => a.number - b.number);
	const active = ordered.filter(
		(s) => s.startedAt && s.conclusion !== "skipped",
	);
	const owner: number[] = [];
	let cur = 0;
	let last: number | null = null;
	const start = (i: number) => second(active[i]?.startedAt ?? null) ?? 0;
	const end = (i: number) =>
		second(active[i]?.completedAt ?? null) ?? Number.POSITIVE_INFINITY;
	for (const line of lines) {
		if (line.at !== null) last = Math.floor(line.at / 1000);
		const t = last;
		const text = stripAnsi(line.text).replace(/^﻿/, "");
		let moved = false;
		// Before the current step's end second every line is still its own;
		// composite actions print `Run` groups of their own.
		if (t === null || t >= end(cur)) {
			for (let j = cur + 1; j < active.length; j++) {
				if (t !== null && start(j) > t + 1) break;
				if (STARTS[kindOf(active[j]?.name ?? "")].test(text)) {
					cur = j;
					moved = true;
					break;
				}
				// Without times only the very next step can start here.
				if (t === null) break;
			}
		}
		if (!moved && t !== null && t > end(cur)) {
			let next = cur;
			for (let j = cur + 1; j < active.length; j++) {
				if (start(j) > t) break;
				next = j;
				if (end(j) >= t) break;
			}
			cur = next;
		}
		owner.push(cur);
	}
	const sections = new Map<number, StepSection>();
	for (const s of ordered)
		sections.set(s.number, {
			number: s.number,
			name: s.name,
			start: -1,
			end: -2,
		});
	owner.forEach((index, i) => {
		const step = active[index];
		if (!step) return;
		const section = sections.get(step.number);
		if (!section) return;
		if (section.start < 0) section.start = i;
		section.end = i;
	});
	return [...sections.values()];
};

/** The lines of one step, by its section. */
export const sectionLines = <T>(
	lines: T[],
	section: StepSection | undefined,
) =>
	section && section.start >= 0
		? lines.slice(section.start, section.end + 1)
		: [];
