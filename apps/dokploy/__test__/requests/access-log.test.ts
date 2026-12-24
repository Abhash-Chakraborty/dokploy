import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
	accessLogHoursCommand,
	accessLogRowsCommand,
	parseHours,
	parseRows,
} from "@dokploy/server/services/abhash/access-log";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ dir: "" }));
vi.mock("@dokploy/server/constants", async (original) => ({
	...(await original<typeof import("@dokploy/server/constants")>()),
	paths: () => ({ DYNAMIC_TRAEFIK_PATH: state.dir }),
}));

const entry = (time: string, host: string, status: number) =>
	JSON.stringify({
		DownstreamStatus: status,
		RequestHost: host,
		RequestPath: `/?next="${host}"`,
		StartUTC: time,
		time,
	});

const filter = {
	start: new Date("2026-12-22T00:00:00Z"),
	end: new Date("2026-12-24T12:00:00Z"),
};

describe("parsing", () => {
	it("adds up hours that come in pieces and drops ones out of range", () => {
		expect(
			parseHours(
				"  2 2026-12-24T10\n 1 2026-12-24T09\n 3 2026-12-24T10\n 9 2026-12-21T10\nnoise",
				filter,
			),
		).toEqual([
			{ hour: "2026-12-24T09:00:00Z", count: 1 },
			{ hour: "2026-12-24T10:00:00Z", count: 5 },
		]);
	});

	it("matches the host itself, not any text in the line", () => {
		const output = [
			entry("2026-12-24T10:00:00Z", "a.example.com", 200),
			entry("2026-12-24T11:00:00Z", "b.example.com", 200),
			"{broken",
		].join("\n");
		expect(
			parseRows(output, { ...filter, host: "B.example" }).map(
				(row) => row.RequestHost,
			),
		).toEqual(["b.example.com"]);
	});
});

describe.skipIf(process.platform !== "linux")("commands", () => {
	const sh = (command: string) =>
		execFileSync("sh", ["-c", command], { encoding: "utf8" });

	beforeAll(() => {
		state.dir = join(mkdtempSync(join(tmpdir(), "access-log-")), "it's here");
		mkdirSync(state.dir);
		const write = (name: string, lines: string[], mtime: string) => {
			const text = `${lines.join("\n")}\n`;
			const file = join(state.dir, name);
			writeFileSync(file, name.endsWith(".gz") ? gzipSync(text) : text);
			utimesSync(file, new Date(mtime), new Date(mtime));
		};
		write(
			"access.log.3.gz",
			[entry("2026-12-20T10:00:00Z", "old.com", 200)],
			"2026-12-20T23:00:00Z",
		);
		write(
			"access.log.2.gz",
			[entry("2026-12-23T10:00:00Z", "a.com", 502)],
			"2026-12-23T23:00:00Z",
		);
		write(
			"access.log",
			[
				entry("2026-12-24T10:00:00Z", "a.com", 200),
				entry("2026-12-24T10:30:00Z", "b.com", 404),
			],
			"2026-12-24T11:00:00Z",
		);
	});
	afterAll(() => rmSync(join(state.dir, ".."), { recursive: true }));

	it("reads rotated and compressed files, newest first", () => {
		const rows = parseRows(sh(accessLogRowsCommand(null, filter)), filter);
		expect(rows.map((row) => row.StartUTC)).toEqual([
			"2026-12-24T10:30:00Z",
			"2026-12-24T10:00:00Z",
			"2026-12-23T10:00:00Z",
		]);
	});

	it("filters by status and host on the server", () => {
		expect(
			sh(accessLogRowsCommand(null, { ...filter, status: ["server"] }))
				.trim()
				.split("\n"),
		).toHaveLength(1);
		const hostile = { ...filter, host: "'; touch /tmp/owned; '" };
		expect(sh(accessLogRowsCommand(null, hostile))).toBe("");
	});

	it("counts every request per hour", () => {
		expect(
			parseHours(sh(accessLogHoursCommand(null, filter.start)), filter),
		).toEqual([
			{ hour: "2026-12-23T10:00:00Z", count: 1 },
			{ hour: "2026-12-24T10:00:00Z", count: 2 },
		]);
	});
});
