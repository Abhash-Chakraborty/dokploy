import {
	defaultDomainPort,
	envTextDefinesPort,
	runtimePortFor,
	withRuntimePort,
} from "@dokploy/server/services/abhash/builds/runtime-port";
import { describe, expect, it } from "vitest";

const railpack = { sourceType: "github", buildType: "railpack" };

describe("runtime PORT for buildpack apps", () => {
	it("adds PORT=3000 when there is no domain", () => {
		expect(withRuntimePort(["NODE_ENV=production"], railpack)).toEqual([
			"NODE_ENV=production",
			"PORT=3000",
		]);
	});

	it("uses the port of the first application domain", () => {
		const domains = [
			{ port: 8080, domainType: "application", createdAt: "2026-02-01" },
			{ port: 4000, domainType: "preview", createdAt: "2026-01-01" },
			{ port: 5173, domainType: "application", createdAt: "2026-01-15" },
		];
		expect(runtimePortFor({ ...railpack, domains })).toBe(5173);
		expect(runtimePortFor({ ...railpack, domains: [{ port: null }] })).toBe(
			3000,
		);
	});

	it("covers every buildpack builder", () => {
		for (const buildType of [
			"railpack",
			"nixpacks",
			"heroku_buildpacks",
			"paketo_buildpacks",
		]) {
			expect(runtimePortFor({ sourceType: "git", buildType })).toBe(3000);
		}
	});

	it("leaves Dockerfile, image and static apps alone", () => {
		expect(
			withRuntimePort([], { sourceType: "github", buildType: "dockerfile" }),
		).toEqual([]);
		expect(
			withRuntimePort([], { sourceType: "docker", buildType: "railpack" }),
		).toEqual([]);
		expect(
			withRuntimePort([], { sourceType: "github", buildType: "static" }),
		).toEqual([]);
	});

	it("keeps the user's own PORT", () => {
		expect(withRuntimePort(["PORT=8000"], railpack)).toEqual(["PORT=8000"]);
		expect(withRuntimePort(["PORTAL=x"], railpack)).toEqual([
			"PORTAL=x",
			"PORT=3000",
		]);
		expect(envTextDefinesPort("A=1\nPORT=8000")).toBe(true);
		expect(envTextDefinesPort("export PORT=8000")).toBe(true);
		expect(envTextDefinesPort("PORTAL=1\n# PORT=1")).toBe(false);
		expect(envTextDefinesPort(null)).toBe(false);
	});

	it("defaults static domains to 80 and the rest to 3000", () => {
		expect(defaultDomainPort({ sourceType: "git", buildType: "static" })).toBe(
			80,
		);
		expect(defaultDomainPort(railpack)).toBe(3000);
		expect(
			defaultDomainPort({ sourceType: "docker", buildType: "static" }),
		).toBe(3000);
	});
});
