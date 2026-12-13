import { notifications } from "@dokploy/server/db/schema";
import {
	channelsFor,
	coversProject,
} from "@dokploy/server/utils/notifications/scope";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

const render = (clause: SQL | undefined) => {
	if (!clause) throw new Error("expected a where clause");
	return new PgDialect().sqlToQuery(clause);
};

describe("coversProject", () => {
	it("treats null and empty lists as every project", () => {
		expect(coversProject(null, "p1")).toBe(true);
		expect(coversProject([], "p1")).toBe(true);
		expect(coversProject(undefined, null)).toBe(true);
	});

	it("matches only the listed projects", () => {
		expect(coversProject(["p1", "p2"], "p2")).toBe(true);
		expect(coversProject(["p1"], "p3")).toBe(false);
	});

	it("keeps host and server items away from limited channels", () => {
		expect(coversProject(["p1"], null)).toBe(false);
	});
});

describe("channelsFor", () => {
	it("filters by event, organization and project", () => {
		const { sql, params } = render(
			channelsFor(notifications.scheduleFailure, "org-1", "p1"),
		);
		expect(sql).toContain('"notification"."organizationId" = $1');
		expect(sql).toContain('"notification"."scheduleFailure" = $2');
		expect(sql).toContain('"notification"."projectIds" is null');
		expect(sql).toContain('cardinality("notification"."projectIds") = 0');
		expect(sql).toContain('"notification"."projectIds" @> $3');
		expect(params).toEqual(["org-1", true, '{"p1"}', "scheduleFailure", "p1"]);
	});

	it("only reaches unlimited channels without a project", () => {
		const { sql, params } = render(
			channelsFor(notifications.scheduleFailure, "org-1", null),
		);
		expect(sql).not.toContain("@>");
		expect(sql).toContain('"notification"."projectIds" is null');
		expect(params).toEqual(["org-1", true, "scheduleFailure"]);
	});
});
