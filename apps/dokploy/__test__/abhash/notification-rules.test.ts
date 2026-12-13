import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { notifications } from "@dokploy/server/db/schema";
import {
	COLUMN_EVENT_KEYS,
	FORK_EVENT_KEYS,
	isNotifyEventKey,
	legacyForkEvents,
	NOTIFY_EVENT_GROUPS,
	NOTIFY_EVENTS,
} from "@dokploy/server/services/abhash/notifications/catalog";
import { FailedLoginTracker } from "@dokploy/server/services/abhash/notifications/failed-logins";
import {
	channelHearsEvent,
	ruleReaches,
} from "@dokploy/server/services/abhash/notifications/match";
import {
	channelHasEvent,
	channelsFor,
} from "@dokploy/server/utils/notifications/scope";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

const render = (clause: SQL | undefined) => {
	if (!clause) throw new Error("expected a where clause");
	return new PgDialect().sqlToQuery(clause);
};

const rule = (
	events: string[],
	projectIds: string[] | null = null,
	enabled = true,
) => ({ events, projectIds, enabled });

const channel = (extra: Record<string, unknown> = {}) => ({
	projectIds: null as string[] | null,
	serverThreshold: false,
	dokployBackup: false,
	...extra,
});

describe("event catalog", () => {
	it("has unique keys, each in a known group", () => {
		const keys = NOTIFY_EVENTS.map((event) => event.key);
		expect(new Set(keys).size).toBe(keys.length);
		const groups = new Set(NOTIFY_EVENT_GROUPS.map((group) => group.key));
		for (const event of NOTIFY_EVENTS)
			expect(groups.has(event.group)).toBe(true);
	});

	it("covers every switch on the channel row", () => {
		const switches = Object.entries(notifications)
			.filter(
				([, column]) =>
					(column as { dataType?: string }).dataType === "boolean",
			)
			.map(([key]) => key)
			.sort();
		expect([...COLUMN_EVENT_KEYS].sort()).toEqual(switches);
	});

	it("names a catalog event in every sendFactsNotification call", () => {
		const root = path.resolve(__dirname, "../../../../packages/server/src");
		const files: string[] = [];
		const walk = (dir: string) => {
			for (const name of readdirSync(dir)) {
				const full = path.join(dir, name);
				if (statSync(full).isDirectory()) walk(full);
				else if (full.endsWith(".ts")) files.push(full);
			}
		};
		walk(root);
		let calls = 0;
		for (const file of files) {
			const text = readFileSync(file, "utf8");
			for (const match of text.matchAll(/sendFactsNotification\(/g)) {
				const start = match.index ?? 0;
				if (text.slice(start - 13, start) === "export const ") continue;
				const call = text.slice(start, text.indexOf("facts:", start));
				const event = call.match(/event:\s*([^,]+?),\s*\n/s)?.[1];
				expect(event, `${file} has no event key`).toBeDefined();
				// Values the event can take: the literal itself or a ternary's branches.
				const literals = [
					...(event ?? "").matchAll(/(?:^|[?:])\s*"([^"]+)"/g),
				].map((m) => m[1] as string);
				expect(literals.length, `${file}: ${event}`).toBeGreaterThan(0);
				for (const key of literals) {
					if (key === "test") continue;
					expect(isNotifyEventKey(key), `${file}: ${key}`).toBe(true);
				}
				calls++;
			}
		}
		expect(calls).toBeGreaterThanOrEqual(15);
	});
});

describe("channels that never picked fork events", () => {
	it("keep the security alerts every channel got before", () => {
		const events = legacyForkEvents(channel());
		expect(events).toEqual(
			expect.arrayContaining([
				"leaked-key",
				"security-baseline-applied",
				"security-baseline-drift",
				"mesh-policy-rejected",
				"vault-secret-expiry",
			]),
		);
		expect(events).not.toContain("failed-logins");
		expect(events).not.toContain("disk-almost-full");
	});

	it("follow the switch an event used to ride on", () => {
		expect(legacyForkEvents(channel({ serverThreshold: true }))).toEqual(
			expect.arrayContaining(["disk-almost-full", "upkeep-digest"]),
		);
		expect(legacyForkEvents(channel({ dokployBackup: true }))).toContain(
			"recovery-drill-failed",
		);
	});

	it("only lists fork events", () => {
		for (const key of legacyForkEvents(
			channel({ serverThreshold: true, dokployBackup: true }),
		)) {
			expect(FORK_EVENT_KEYS).toContain(key);
		}
	});
});

describe("channelHearsEvent", () => {
	it("uses the channel's own picks once it has them", () => {
		expect(channelHearsEvent(channel(), [], [], "leaked-key")).toBe(false);
		expect(
			channelHearsEvent(channel(), ["failed-logins"], [], "failed-logins"),
		).toBe(true);
	});

	it("reaches a channel through a rule when its own picks do not", () => {
		expect(
			channelHearsEvent(
				channel(),
				[],
				[rule(["firewall-drift"])],
				"firewall-drift",
			),
		).toBe(true);
		expect(
			channelHearsEvent(
				channel(),
				[],
				[rule(["firewall-drift"], null, false)],
				"firewall-drift",
			),
		).toBe(false);
	});

	it("limits project events to the rule's projects", () => {
		const rules = [rule(["leaked-key"], ["p1"])];
		expect(channelHearsEvent(channel(), [], rules, "leaked-key", ["p1"])).toBe(
			true,
		);
		expect(channelHearsEvent(channel(), [], rules, "leaked-key", ["p2"])).toBe(
			false,
		);
	});

	it("limits the channel's own picks to its projects", () => {
		const limited = channel({ projectIds: ["p1"] });
		expect(
			channelHearsEvent(limited, ["leaked-key"], [], "leaked-key", ["p2"]),
		).toBe(false);
		expect(
			channelHearsEvent(limited, ["leaked-key"], [], "leaked-key", ["p1"]),
		).toBe(true);
	});

	it("sends org-level events whatever projects the channel or rule has", () => {
		expect(
			channelHearsEvent(
				channel({ projectIds: ["p1"] }),
				["two-factor-disabled"],
				[],
				"two-factor-disabled",
			),
		).toBe(true);
		expect(
			channelHearsEvent(
				channel(),
				[],
				[rule(["server-offline"], ["p1"])],
				"server-offline",
			),
		).toBe(true);
	});
});

describe("channelsFor with rules", () => {
	it("matches the switch or a rule with the event and project", () => {
		const { sql, params } = render(
			channelsFor(notifications.appDeploy, "org-1", "p1"),
		);
		expect(sql).toContain('"notification"."organizationId" = $1');
		expect(sql).toContain('"notification"."appDeploy" = $2');
		expect(sql).toContain("from abhash_notification_rule r");
		expect(sql).toContain(
			'r.notification_id = "notification"."notificationId"',
		);
		expect(sql).toContain("= any(r.events)");
		expect(sql).toContain("= any(r.project_ids)");
		expect(params).toEqual(["org-1", true, '{"p1"}', "appDeploy", "p1"]);
	});

	it("only reaches rules for every project without a project", () => {
		const { sql } = render(channelsFor(notifications.appDeploy, "org-1", null));
		expect(sql).toContain("cardinality(r.project_ids) = 0");
		expect(sql).not.toContain("any(r.project_ids)");
	});

	it("skips the project check for server and org events", () => {
		const { sql, params } = render(
			channelHasEvent(notifications.serverThreshold),
		);
		expect(sql).toContain('"notification"."serverThreshold" = $1');
		expect(sql).not.toContain("project_ids");
		expect(params).toEqual([true, "serverThreshold"]);
	});

	it("writes rule columns by name so relational queries keep them", () => {
		const { sql } = render(ruleReaches("appDeploy", "p1"));
		expect(sql).not.toContain('"abhash_notification_rule".');
	});
});

describe("FailedLoginTracker", () => {
	const minute = 60_000;

	it("alerts on the fifth failure inside ten minutes", () => {
		const tracker = new FailedLoginTracker();
		const counts = [0, 1, 2, 3, 4].map((i) =>
			tracker.record("email:a@example.com", i * minute),
		);
		expect(counts).toEqual([null, null, null, null, 5]);
	});

	it("forgets failures older than the window", () => {
		const tracker = new FailedLoginTracker();
		for (const at of [0, 1, 2, 3]) tracker.record("ip:1.2.3.4", at * minute);
		expect(tracker.record("ip:1.2.3.4", 11 * minute)).toBeNull();
	});

	it("alerts once per window, then again after it", () => {
		const tracker = new FailedLoginTracker();
		for (const at of [0, 1, 2, 3, 4]) tracker.record("ip:9.9.9.9", at * minute);
		expect(tracker.record("ip:9.9.9.9", 5 * minute)).toBeNull();
		expect(tracker.record("ip:9.9.9.9", 9 * minute)).toBeNull();
		let alerted: number | null = null;
		for (const at of [15, 15.5, 16, 16.5, 17]) {
			alerted = tracker.record("ip:9.9.9.9", at * minute) ?? alerted;
		}
		expect(alerted).toBe(5);
	});

	it("counts each email and IP on its own", () => {
		const tracker = new FailedLoginTracker();
		for (const at of [0, 1, 2, 3]) tracker.record("email:a@example.com", at);
		expect(tracker.record("email:b@example.com", 5)).toBeNull();
	});
});
