import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	detectLevel,
	filterLogLines,
	parseLogLine,
	parseLogText,
	splitTimestamp,
} from "@dokploy/server/services/abhash/logs/search";
import {
	parseServerLogLine,
	pruneServerLog,
	readServerLog,
	rotateServerLog,
	SERVER_LOG_FILE,
} from "@dokploy/server/services/abhash/logs/server-log";
import { containerLogsCommand } from "@dokploy/server/services/abhash/logs/sources";
import { describe, expect, it } from "vitest";

describe("detectLevel", () => {
	it("prefers a stated level", () => {
		expect(detectLevel('{"level":"warn","msg":"error budget low"}')).toBe(
			"warn",
		);
		expect(detectLevel("time=1 level=error msg=boom")).toBe("error");
		expect(detectLevel("[DEBUG] cache miss")).toBe("debug");
		expect(detectLevel('{"level":50,"msg":"x"}')).toBe("error");
		expect(detectLevel('{"level":30,"msg":"failed to cache"}')).toBe("info");
	});

	it("falls back to the words a line uses", () => {
		expect(detectLevel("Error: Cannot find module 'next'")).toBe("error");
		expect(detectLevel("npm ERR! code ELIFECYCLE")).toBe("error");
		expect(detectLevel("Build failed with 2 errors")).toBe("error");
		expect(detectLevel("npm WARN deprecated rimraf@3")).toBe("warn");
		expect(detectLevel("Compiled 0 errors in 3s")).toBe("info");
		expect(detectLevel("Listening on :3000")).toBe("info");
	});
});

describe("splitTimestamp", () => {
	it("reads docker --timestamps output", () => {
		expect(splitTimestamp("2026-12-11T10:15:02.123456789Z GET / 200")).toEqual({
			time: "2026-12-11T10:15:02.123Z",
			rest: "GET / 200",
		});
	});

	it("treats a time without zone as UTC and leaves other lines alone", () => {
		expect(splitTimestamp("2026-12-11 10:15:02 started").time).toBe(
			"2026-12-11T10:15:02.000Z",
		);
		expect(splitTimestamp("Step 3/9 : RUN pnpm i")).toEqual({
			time: null,
			rest: "Step 3/9 : RUN pnpm i",
		});
	});

	it("strips colour codes before matching", () => {
		const line = parseLogLine("\u001b[31merror\u001b[0m: boom\r", "web");
		expect(line).toEqual({
			time: null,
			level: "error",
			message: "error: boom",
			source: "web",
		});
	});
});

describe("filterLogLines", () => {
	const lines = parseLogText(
		[
			"2026-12-11T10:00:00Z info: server started",
			"2026-12-11T10:05:00Z warning: slow query on Orders",
			"2026-12-11T10:10:00Z Error: connection refused to orders-db",
			"2026-12-11T11:00:00Z debug: cache warm",
			"2026-12-11T12:00:00Z error: orders queue full",
			"no time here, orders mentioned",
		].join("\n"),
	);

	it("matches text without case", () => {
		const { lines: kept, matched } = filterLogLines(lines, { text: "ORDERS" });
		expect(matched).toBe(4);
		expect(kept.map((line) => line.message)).toEqual([
			"warning: slow query on Orders",
			"Error: connection refused to orders-db",
			"error: orders queue full",
			"no time here, orders mentioned",
		]);
	});

	it("keeps the chosen level and anything worse", () => {
		expect(filterLogLines(lines, { level: "warn" }).matched).toBe(3);
		expect(filterLogLines(lines, { level: "error" }).matched).toBe(2);
		expect(filterLogLines(lines, { level: "info" }).matched).toBe(5);
		expect(filterLogLines(lines, {}).matched).toBe(6);
	});

	it("filters by time and lets untimed lines through", () => {
		const { lines: kept } = filterLogLines(lines, {
			since: new Date("2026-12-11T10:05:00Z"),
			until: new Date("2026-12-11T11:00:00Z"),
		});
		expect(kept.map((line) => line.time)).toEqual([
			"2026-12-11T10:05:00.000Z",
			"2026-12-11T10:10:00.000Z",
			"2026-12-11T11:00:00.000Z",
			null,
		]);
	});

	it("combines filters and keeps the newest lines up to the limit", () => {
		const { lines: kept, matched } = filterLogLines(lines, {
			text: "orders",
			level: "error",
			limit: 1,
		});
		expect(matched).toBe(2);
		expect(kept.map((line) => line.message)).toEqual([
			"error: orders queue full",
		]);
	});
});

describe("Dokploy server log", () => {
	const entry = (time: string, level: string, msg: string) =>
		`${JSON.stringify({ time, level, msg })}\n`;

	it("parses its own lines and skips anything else", () => {
		expect(
			parseServerLogLine(entry("2026-12-11T10:00:00Z", "warn", "x")),
		).toEqual({ time: "2026-12-11T10:00:00Z", level: "warn", message: "x" });
		expect(parseServerLogLine("not json")).toBeNull();
		expect(parseServerLogLine('{"time":"t"}')).toBeNull();
	});

	it("reads rotated files oldest first and applies retention", async () => {
		const dir = mkdtempSync(join(tmpdir(), "server-log-"));
		const file = join(dir, SERVER_LOG_FILE);
		writeFileSync(
			`${file}.1`,
			entry("2026-11-01T00:00:00Z", "error", "old failure") +
				entry("2026-12-10T08:00:00Z", "info", "deploy queued"),
		);
		writeFileSync(
			file,
			entry("2026-12-11T09:00:00Z", "error", "deploy failed"),
		);
		const now = Date.parse("2026-12-11T10:00:00Z");
		const all = await readServerLog({}, { dir, retentionDays: 14, now });
		expect(all.lines.map((line) => line.message)).toEqual([
			"deploy queued",
			"deploy failed",
		]);
		const errors = await readServerLog(
			{ level: "error", text: "deploy" },
			{ dir, retentionDays: 14, now },
		);
		expect(errors.lines.map((line) => line.message)).toEqual(["deploy failed"]);
	});

	it("rotates by shifting files and prunes old ones", async () => {
		const dir = mkdtempSync(join(tmpdir(), "server-log-"));
		const file = join(dir, SERVER_LOG_FILE);
		writeFileSync(file, "current");
		writeFileSync(`${file}.1`, "previous");
		const state = {
			dir,
			file,
			maxBytes: 10,
			maxFiles: 3,
			size: 7,
			retentionDays: () => 7,
		};
		rotateServerLog(state);
		expect(readFileSync(`${file}.1`, "utf8")).toBe("current");
		expect(readFileSync(`${file}.2`, "utf8")).toBe("previous");
		expect(state.size).toBe(0);

		const old = (Date.now() - 30 * 86_400_000) / 1000;
		utimesSync(`${file}.2`, old, old);
		await pruneServerLog(state);
		expect(() => readFileSync(`${file}.2`)).toThrow();
		expect(readFileSync(`${file}.1`, "utf8")).toBe("current");
	});
});

describe("containerLogsCommand", () => {
	it("reads every container of an app with timestamps and the time window", () => {
		const command = containerLogsCommand(
			"application",
			{ appName: "web-abc123", serverId: null },
			{
				since: new Date("2026-12-11T10:00:00Z"),
				until: new Date("2026-12-11T11:00:00Z"),
			},
		);
		expect(command).toContain(
			"--filter 'label=com.docker.swarm.service.name=web-abc123'",
		);
		expect(command).toContain(
			"docker logs --timestamps --tail 5000 --since 2026-12-11T10:00:00.000Z --until 2026-12-11T11:00:00.000Z",
		);
	});

	it("uses the compose project or stack label", () => {
		expect(
			containerLogsCommand(
				"compose",
				{ appName: "shop", serverId: null, composeType: "docker-compose" },
				{},
			),
		).toContain("label=com.docker.compose.project=shop");
		expect(
			containerLogsCommand(
				"compose",
				{ appName: "shop", serverId: null, composeType: "stack" },
				{},
			),
		).toContain("label=com.docker.stack.namespace=shop");
	});

	it("refuses names that are not plain app names", () => {
		expect(() =>
			containerLogsCommand(
				"application",
				{ appName: "x; rm -rf /", serverId: null },
				{},
			),
		).toThrow();
	});
});
