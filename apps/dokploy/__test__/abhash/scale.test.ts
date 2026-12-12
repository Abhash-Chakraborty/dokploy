import {
	averageTaskLoad,
	decideScale,
	findReferencingKeys,
	type PoolCandidate,
	pickPoolServer,
	planAppsFollow,
	planDatabaseMove,
	rewriteEnv,
	scoreDatabaseServers,
} from "@dokploy/server/services/abhash/scale/logic";
import { parseProbe } from "@dokploy/server/services/abhash/scale/pool";
import {
	parsePostgresLag,
	parseRedisReplication,
} from "@dokploy/server/services/abhash/scale/replicas";
import { describe, expect, it } from "vitest";

const GIB = 1024 ** 3;

const server = (over: Partial<PoolCandidate>): PoolCandidate => ({
	serverId: "s",
	name: "s",
	active: true,
	diskFreeBytes: 50 * GIB,
	memoryFreeBytes: 4 * GIB,
	databases: 0,
	...over,
});

describe("database pool placement", () => {
	it("picks the server with the most room", () => {
		const { best } = pickPoolServer([
			server({ serverId: "a", name: "db-a", diskFreeBytes: 20 * GIB }),
			server({ serverId: "b", name: "db-b", diskFreeBytes: 80 * GIB }),
		]);
		expect(best?.serverId).toBe("b");
		expect(best?.reason).toContain("80 GB disk free");
	});

	it("spreads databases over equal servers", () => {
		const { best } = pickPoolServer([
			server({ serverId: "a", name: "db-a", databases: 3 }),
			server({ serverId: "b", name: "db-b", databases: 1 }),
		]);
		expect(best?.serverId).toBe("b");
	});

	it("weighs free memory above a little extra disk", () => {
		const { best } = pickPoolServer([
			server({
				serverId: "a",
				diskFreeBytes: 40 * GIB,
				memoryFreeBytes: 1 * GIB,
			}),
			server({
				serverId: "b",
				diskFreeBytes: 35 * GIB,
				memoryFreeBytes: 6 * GIB,
			}),
		]);
		expect(best?.serverId).toBe("b");
	});

	it("skips servers that are off or nearly full", () => {
		const scored = scoreDatabaseServers([
			server({ serverId: "off", active: false }),
			server({ serverId: "full", diskFreeBytes: 1 * GIB }),
			server({ serverId: "ok", diskFreeBytes: 10 * GIB }),
		]);
		expect(scored[0]).toMatchObject({ serverId: "ok", usable: true });
		expect(
			scored
				.filter((s) => !s.usable)
				.map((s) => s.serverId)
				.sort(),
		).toEqual(["full", "off"]);
		expect(scored.find((s) => s.serverId === "full")?.reason).toBe(
			"Only 1.0 GB disk free",
		);
	});

	it("returns no server when none is usable", () => {
		expect(pickPoolServer([server({ active: false })]).best).toBeNull();
	});

	it("still places on servers that were never measured", () => {
		const { best } = pickPoolServer([
			server({ serverId: "new", diskFreeBytes: null, memoryFreeBytes: null }),
		]);
		expect(best?.reason).toBe("Not measured yet, 0 databases");
	});

	it("reads the probe output", () => {
		expect(
			parseProbe(
				"disk 53687091200 107374182400\nmem 4294967296 8589934592\npg shop-db-abc 12\npg broken\n",
			),
		).toEqual({
			diskFreeBytes: 53687091200,
			diskTotalBytes: 107374182400,
			memoryFreeBytes: 4294967296,
			memoryTotalBytes: 8589934592,
			connections: { "shop-db-abc": 12 },
		});
	});
});

describe("database move planning", () => {
	it("copies Postgres while it runs and freezes only for the last copy", () => {
		const plan = planDatabaseMove({
			engine: "postgres",
			sameSwarm: false,
			sizeBytes: 100 * 1024 ** 2,
		});
		expect(plan.method).toBe("dump-freeze");
		expect(plan.downtime).toBe("A few seconds");
		expect(plan.steps).toContain("Freeze writes and close connections");
	});

	it("keeps stop-and-copy for other engines", () => {
		for (const engine of ["mysql", "mariadb", "mongo", "redis"] as const) {
			expect(planDatabaseMove({ engine, sameSwarm: false }).method).toBe(
				"stop-copy",
			);
		}
	});

	it("falls back to stop-and-copy inside one Swarm and says why", () => {
		const plan = planDatabaseMove({ engine: "postgres", sameSwarm: true });
		expect(plan.method).toBe("stop-copy");
		expect(plan.warnings[0]).toContain("one Swarm");
	});

	it("warns that a large database freezes for a full dump", () => {
		const plan = planDatabaseMove({
			engine: "postgres",
			sameSwarm: false,
			sizeBytes: 20 * GIB,
		});
		expect(plan.downtime).toContain("full dump");
	});
});

describe("apps follow a moved database", () => {
	const env = [
		"DATABASE_URL=postgresql://shop:pw@shop-db-x1y2:5432/shop",
		"REPLICA_URL=postgres://ro@shop-db-x1y2-replica:5432/shop",
		"REDIS_URL=redis://cache:6379",
		"# OLD=shop-db-x1y2",
		"PGHOST=shop-db-x1y2",
	].join("\n");

	it("finds only keys that name the database host", () => {
		expect(findReferencingKeys(env, "shop-db-x1y2")).toEqual([
			"DATABASE_URL",
			"PGHOST",
		]);
		expect(findReferencingKeys(null, "shop-db-x1y2")).toEqual([]);
	});

	it("keeps the internal address on the database's new server", () => {
		const [change] = planAppsFollow({
			database: { appName: "shop-db-x1y2", port: 5432, databaseServerId: "b" },
			targetServerId: "b",
			targetAddress: "100.64.0.9",
			externalPort: 5433,
			services: [
				{
					serviceType: "application",
					serviceId: "1",
					name: "shop",
					serverId: "b",
					env,
				},
			],
		});
		expect(change?.to).toBe("shop-db-x1y2:5432");
	});

	it("uses the server address and published port from another server", () => {
		const changes = planAppsFollow({
			database: { appName: "shop-db-x1y2", port: 5432, databaseServerId: "b" },
			targetServerId: "b",
			targetAddress: "100.64.0.9",
			externalPort: 5433,
			services: [
				{
					serviceType: "application",
					serviceId: "1",
					name: "shop",
					serverId: "a",
					env,
				},
				{
					serviceType: "compose",
					serviceId: "2",
					name: "blog",
					serverId: null,
					env: "X=1",
				},
			],
		});
		expect(changes).toHaveLength(1);
		expect(changes[0]?.to).toBe("100.64.0.9:5433");
		expect(changes[0]?.keys).toEqual(["DATABASE_URL", "PGHOST"]);
	});

	it("flags services that can't reach a database without a published port", () => {
		const [change] = planAppsFollow({
			database: { appName: "shop-db-x1y2", port: 5432, databaseServerId: "b" },
			targetServerId: "b",
			targetAddress: "100.64.0.9",
			externalPort: null,
			services: [
				{
					serviceType: "application",
					serviceId: "1",
					name: "shop",
					serverId: "a",
					env,
				},
			],
		});
		expect(change?.to).toBeNull();
		expect(change?.note).toContain("external port");
	});

	it("rewrites host and port in the picked keys only", () => {
		const next = rewriteEnv(
			env,
			["DATABASE_URL", "PGHOST"],
			"shop-db-x1y2",
			"100.64.0.9:5433",
		);
		expect(next).toContain(
			"DATABASE_URL=postgresql://shop:pw@100.64.0.9:5433/shop",
		);
		expect(next).toContain("PGHOST=100.64.0.9:5433");
		expect(next).toContain(
			"REPLICA_URL=postgres://ro@shop-db-x1y2-replica:5432/shop",
		);
		expect(next).toContain("# OLD=shop-db-x1y2");
	});
});

describe("autoscaler decisions", () => {
	const now = new Date("2026-12-12T12:00:00Z");
	const base = {
		minReplicas: 1,
		maxReplicas: 4,
		cpuTarget: 70,
		memoryTarget: null,
		cooldownSeconds: 300,
		lastScaledAt: null,
		now,
		memory: null,
	};

	it("scales up in proportion to the overload", () => {
		expect(decideScale({ ...base, current: 2, cpu: 140 })).toMatchObject({
			action: "up",
			to: 4,
		});
		expect(decideScale({ ...base, current: 1, cpu: 75 })).toMatchObject({
			action: "up",
			to: 2,
		});
	});

	it("never goes past the maximum", () => {
		expect(decideScale({ ...base, current: 3, cpu: 300 }).to).toBe(4);
		expect(decideScale({ ...base, current: 4, cpu: 300 })).toMatchObject({
			action: "hold",
			reason: expect.stringContaining("At the maximum"),
		});
	});

	it("holds inside the hysteresis band", () => {
		expect(decideScale({ ...base, current: 3, cpu: 50 }).action).toBe("hold");
		expect(decideScale({ ...base, current: 3, cpu: 40 })).toMatchObject({
			action: "down",
			to: 2,
		});
	});

	it("waits for the cool-down before changing again", () => {
		const recent = new Date(now.getTime() - 60_000);
		expect(
			decideScale({ ...base, current: 2, cpu: 200, lastScaledAt: recent }),
		).toMatchObject({
			action: "hold",
			reason: expect.stringContaining("Cooling"),
		});
		expect(
			decideScale({ ...base, current: 3, cpu: 5, lastScaledAt: recent }).action,
		).toBe("hold");
		const old = new Date(now.getTime() - 301_000);
		expect(
			decideScale({ ...base, current: 3, cpu: 5, lastScaledAt: old }).action,
		).toBe("down");
	});

	it("never goes below the minimum and restores it first", () => {
		expect(
			decideScale({ ...base, minReplicas: 2, current: 2, cpu: 1 }).action,
		).toBe("hold");
		expect(
			decideScale({ ...base, minReplicas: 2, current: 1, cpu: 1 }),
		).toMatchObject({
			action: "up",
			to: 2,
		});
		expect(decideScale({ ...base, current: 6, cpu: 1 })).toMatchObject({
			action: "down",
			to: 4,
		});
	});

	it("scales on whichever target is furthest over", () => {
		expect(
			decideScale({
				...base,
				memoryTarget: 80,
				current: 2,
				cpu: 10,
				memory: 95,
			}),
		).toMatchObject({ action: "up", to: 3 });
		expect(
			decideScale({
				...base,
				memoryTarget: 80,
				current: 2,
				cpu: 10,
				memory: 70,
			}).action,
		).toBe("hold");
	});

	it("holds when there are no metrics", () => {
		expect(decideScale({ ...base, current: 2, cpu: null }).reason).toBe(
			"No metrics yet",
		);
	});

	it("averages load over the app's own tasks only", () => {
		expect(
			averageTaskLoad("shop-web", [
				{ Name: "shop-web.1.abc", CPUPerc: "80.00%", MemPerc: "40.00%" },
				{ Name: "shop-web.2.def", CPUPerc: "40.00%", MemPerc: "20.00%" },
				{ Name: "shop-web-worker.1.x", CPUPerc: "99%", MemPerc: "99%" },
			]),
		).toEqual({ tasks: 2, cpu: 60, memory: 30 });
		expect(averageTaskLoad("none", [])).toEqual({
			tasks: 0,
			cpu: null,
			memory: null,
		});
	});
});

describe("replica health", () => {
	it("reads Postgres lag", () => {
		expect(parsePostgresLag("0\n")).toMatchObject({
			state: "streaming",
			lagSeconds: 0,
		});
		expect(parsePostgresLag("-1")).toMatchObject({ state: "promoted" });
		expect(parsePostgresLag("")).toMatchObject({ state: "starting" });
	});

	it("reads Redis replication info", () => {
		expect(
			parseRedisReplication(
				"# Replication\r\nrole:slave\r\nmaster_link_status:up\r\nmaster_last_io_seconds_ago:2\r\n",
			),
		).toMatchObject({ state: "streaming", lagSeconds: 2 });
		expect(parseRedisReplication("role:master\r\n")).toMatchObject({
			state: "promoted",
		});
		expect(
			parseRedisReplication("role:slave\r\nmaster_link_status:down\r\n").state,
		).toBe("broken");
	});
});
