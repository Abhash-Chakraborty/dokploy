import {
	appGroupOf,
	appLabelsFrom,
	groupByApp,
} from "@dokploy/server/utils/docker/container-groups";
import { describe, expect, it } from "vitest";

type Row = {
	name: string;
	composeProject?: string | null;
	stackNamespace?: string | null;
	swarmService?: string | null;
};

describe("appGroupOf", () => {
	it("prefers the compose project, then the stack, then the service", () => {
		expect(
			appGroupOf({
				composeProject: "shop",
				stackNamespace: "stack",
				swarmService: "svc",
			}),
		).toEqual({ key: "shop", kind: "compose" });
		expect(
			appGroupOf({
				stackNamespace: "monitoring",
				swarmService: "monitoring_grafana",
			}),
		).toEqual({ key: "monitoring", kind: "stack" });
		expect(appGroupOf({ swarmService: "web-app-x1y2z3" })).toEqual({
			key: "web-app-x1y2z3",
			kind: "service",
		});
	});

	it("treats blank labels as missing, so the container stands alone", () => {
		expect(
			appGroupOf({
				composeProject: " ",
				stackNamespace: "",
				swarmService: null,
			}),
		).toBeNull();
		expect(appGroupOf({})).toBeNull();
	});

	it("reads the labels Docker sets", () => {
		expect(
			appLabelsFrom({
				"com.docker.compose.project": "shop",
				"com.docker.compose.service": "db",
			}),
		).toEqual({
			composeProject: "shop",
			stackNamespace: null,
			swarmService: null,
		});
		expect(appLabelsFrom(null)).toEqual({
			composeProject: null,
			stackNamespace: null,
			swarmService: null,
		});
	});
});

describe("groupByApp", () => {
	const rows: Row[] = [
		{ name: "shop-web-1", composeProject: "shop" },
		{ name: "redis" },
		{ name: "api.1.abc", swarmService: "api" },
		{ name: "shop-db-1", composeProject: "shop" },
		{
			name: "grafana.1.x",
			stackNamespace: "monitoring",
			swarmService: "monitoring_grafana",
		},
		{ name: "postgres" },
	];

	it("buckets by app, sorted by name, and keeps standalone containers apart", () => {
		const { groups, rest } = groupByApp(rows, appGroupOf);
		expect(
			groups.map((g) => [g.key, g.kind, g.items.map((r) => r.name)]),
		).toEqual([
			["api", "service", ["api.1.abc"]],
			["monitoring", "stack", ["grafana.1.x"]],
			["shop", "compose", ["shop-web-1", "shop-db-1"]],
		]);
		expect(rest.map((r) => r.name)).toEqual(["redis", "postgres"]);
	});

	it("keeps the input order inside a group, so table sorting carries over", () => {
		const sorted = [...rows].sort((a, b) => b.name.localeCompare(a.name));
		const shop = groupByApp(sorted, appGroupOf).groups.find(
			(g) => g.key === "shop",
		);
		expect(shop?.items.map((r) => r.name)).toEqual(["shop-web-1", "shop-db-1"]);
	});

	it("puts a compose project and a service with the same name in one group", () => {
		const { groups } = groupByApp(
			[
				{ name: "a", composeProject: "app" },
				{ name: "b", swarmService: "app" },
			] satisfies Row[],
			appGroupOf,
		);
		expect(groups).toHaveLength(1);
		expect(groups[0]?.items).toHaveLength(2);
	});

	it("returns nothing for an empty list", () => {
		expect(groupByApp([], appGroupOf)).toEqual({ groups: [], rest: [] });
	});
});
