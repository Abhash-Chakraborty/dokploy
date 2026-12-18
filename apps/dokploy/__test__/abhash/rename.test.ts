import {
	buildRenamePlan,
	checkNewName,
	findNameReferences,
	RenameError,
	renamedVolume,
	rewriteNameReferences,
	rewriteTraefikConfig,
	withAlias,
} from "@dokploy/server/services/abhash/rename/logic";
import { describe, expect, it } from "vitest";

describe("checkNewName", () => {
	it("cleans and accepts a plain name", () => {
		expect(checkNewName("ballons-api-1ykojb", " Ballons API ")).toBe(
			"ballons-api",
		);
	});

	it("refuses the same name, bad characters and overlong names", () => {
		expect(() => checkNewName("web", "web")).toThrow(RenameError);
		expect(() => checkNewName("web-x1", "web.app")).toThrow(/lowercase/);
		expect(() => checkNewName("web-x1", "-web")).toThrow(/lowercase/);
		expect(() => checkNewName("web-x1", "a".repeat(64))).toThrow(/63/);
	});
});

describe("renamedVolume", () => {
	it("renames the database data volume and compose project volumes", () => {
		expect(
			renamedVolume(
				"ballons-db-3zsbmj-data",
				"ballons-db-3zsbmj",
				"ballons-db",
			),
		).toBe("ballons-db-data");
		expect(renamedVolume("acme-x1_db-data", "acme-x1", "acme")).toBe(
			"acme_db-data",
		);
		expect(renamedVolume("acme-x1", "acme-x1", "acme")).toBe("acme");
	});

	it("leaves volumes the user named freely", () => {
		expect(renamedVolume("gise_pgdata", "gis-db-i28l93", "gis-db")).toBeNull();
		expect(renamedVolume("acme-x12-data", "acme-x1", "acme")).toBeNull();
	});
});

describe("env references", () => {
	const env = [
		"DATABASE_URL=postgres://u:p@ballons-db-3zsbmj:5432/app",
		"API_URL=http://ballons-api-1ykojb-api-1:4000",
		"OTHER=ballons-db-3zsbmj2:5432",
		"PUBLIC=https://ballons-db-3zsbmj.example.com",
		"# COMMENT=ballons-db-3zsbmj",
		"export READ_URL=ballons-db-3zsbmj",
	].join("\n");

	it("finds keys that use the old name as a host", () => {
		expect(findNameReferences(env, "ballons-db-3zsbmj")).toEqual([
			"DATABASE_URL",
			"READ_URL",
		]);
		expect(findNameReferences(env, "ballons-api-1ykojb")).toEqual(["API_URL"]);
	});

	it("rewrites only those keys and keeps ports and suffixes", () => {
		const out = rewriteNameReferences(
			env,
			["DATABASE_URL", "READ_URL"],
			"ballons-db-3zsbmj",
			"ballons-db",
		);
		expect(out).toContain("DATABASE_URL=postgres://u:p@ballons-db:5432/app");
		expect(out).toContain("export READ_URL=ballons-db");
		expect(out).toContain("OTHER=ballons-db-3zsbmj2:5432");
		const api = rewriteNameReferences(
			env,
			["API_URL"],
			"ballons-api-1ykojb",
			"ballons-api",
		);
		expect(api).toContain("API_URL=http://ballons-api-api-1:4000");
	});
});

describe("rewriteTraefikConfig", () => {
	it("renames routers, services, middlewares and the upstream URL", () => {
		const config = [
			"http:",
			"  routers:",
			"    web-x1-router-1:",
			"      rule: Host(`web-x1.example.com`)",
			"      service: web-x1-service-1",
			"      middlewares:",
			"        - redirect-web-x1-1",
			"  services:",
			"    web-x1-service-1:",
			"      loadBalancer:",
			"        servers:",
			"          - url: http://web-x1:3000",
		].join("\n");
		const out = rewriteTraefikConfig(config, "web-x1", "web");
		expect(out).toContain("    web-router-1:");
		expect(out).toContain("service: web-service-1");
		expect(out).toContain("- redirect-web-1");
		expect(out).toContain("url: http://web:3000");
		expect(out).toContain("Host(`web-x1.example.com`)");
	});
});

describe("buildRenamePlan", () => {
	const base = {
		from: "ballons-db-3zsbmj",
		to: "ballons-db",
		references: [],
		manualReferences: [],
		reuseImage: false,
		domains: 0,
		stopFirst: false,
	};

	it("stops a database, copies its volume and keeps an alias", () => {
		const plan = buildRenamePlan({
			...base,
			serviceType: "postgres",
			volumes: [
				{
					from: "ballons-db-3zsbmj-data",
					to: "ballons-db-data",
					sizeBytes: 50 * 1024 * 1024,
				},
			],
			manualReferences: ["vault secret DATABASE_URL"],
		});
		expect(plan.steps[0]).toMatch(/Stop the Swarm service ballons-db-3zsbmj/);
		expect(plan.steps.join("\n")).toMatch(
			/Copy volume ballons-db-3zsbmj-data to ballons-db-data \(50\.0 MiB\)/,
		);
		expect(plan.keepsAlias).toBe(true);
		expect(plan.downtime).toMatch(/volume copy \(50\.0 MiB\)/);
		expect(plan.warnings.join("\n")).toMatch(/vault secret DATABASE_URL/);
		expect(plan.warnings.join("\n")).toMatch(/old volumes stay/);
	});

	it("switches an application without volumes with no downtime", () => {
		const plan = buildRenamePlan({
			...base,
			from: "acme-web-x1",
			to: "acme-web",
			serviceType: "application",
			volumes: [],
			reuseImage: true,
			domains: 2,
		});
		expect(plan.steps[0]).toMatch(/Tag the running image/);
		expect(plan.steps.join("\n")).toMatch(
			/Traefik file acme-web\.yml for 2 domain/,
		);
		expect(plan.downtime).toMatch(/None expected/);
	});

	it("stops a compose stack and lists the services it will point elsewhere", () => {
		const plan = buildRenamePlan({
			...base,
			from: "acme-x1",
			to: "acme",
			serviceType: "compose",
			volumes: [
				{ from: "acme-x1_data", to: "acme_data", sizeBytes: 1024 },
				{ from: "shared-cache", to: null, sizeBytes: null },
			],
			references: [
				{
					serviceType: "application",
					serviceId: "a",
					name: "acme-web",
					keys: ["API_URL"],
				},
			],
		});
		expect(plan.steps[0]).toMatch(
			/docker compose -p acme-x1 down, volumes kept/,
		);
		expect(plan.keepsAlias).toBe(false);
		expect(plan.steps.join("\n")).toMatch(/acme-web \(API_URL\)/);
		expect(plan.warnings.join("\n")).toMatch(/keep their name: shared-cache/);
	});
});

describe("withAlias", () => {
	it("adds the old name to every network once", () => {
		expect(
			withAlias(
				[{ Target: "dokploy-network" }, { Target: "x", Aliases: ["old"] }],
				"old",
			),
		).toEqual([
			{ Target: "dokploy-network", Aliases: ["old"] },
			{ Target: "x", Aliases: ["old"] },
		]);
	});
});
