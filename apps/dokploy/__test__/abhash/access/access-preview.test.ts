import { memberChanges } from "@dokploy/server/services/abhash/rbac/preview";
import { loadRole } from "@dokploy/server/services/abhash/rbac/roles";
import { describe, expect, it } from "vitest";
import { binding, chainFor, memberRow } from "./world";

// Built-in roles resolve without the database.
const roles = new Map(
	await Promise.all(
		["owner", "admin", "member", "viewer", "deployer", "developer"].map(
			async (name) => [name, await loadRole(name, "org-1")] as const,
		),
	),
);
const roleOf = (name: string) => roles.get(name) ?? null;

const changesFor = (
	mode: "engine" | "flags",
	row: ReturnType<typeof memberRow>,
	bindings: ReturnType<typeof binding>[],
) =>
	memberChanges({
		mode,
		row: row as never,
		bindings,
		roleOf,
		chainOf: chainFor,
	});

describe("access change preview", () => {
	it("owners and admins never change", () => {
		expect(
			changesFor("flags", memberRow("admin"), [
				binding("viewer", "project", "p1"),
			]),
		).toEqual([]);
	});

	it("turning the engine on changes nobody whose access is all legacy", () => {
		const row = memberRow("member", {
			accessedProjects: ["p1"],
			accessedEnvironments: ["e1"],
			accessedServices: ["s1", "s2"],
			canCreateServices: true,
		});
		// A stale mirror from an earlier time the engine was on is replaced.
		expect(
			changesFor("engine", row, [
				binding("@org", "project", "p2", { inherit: false }),
			]),
		).toEqual([]);
	});

	it("turning the engine on shows what a team grant adds, per scope", () => {
		const row = memberRow("member", { accessedProjects: ["p1"] });
		const changes = changesFor("engine", row, [
			binding("deployer", "project", "p2", {
				subjectType: "team",
				subjectId: "team-1",
			}),
		]);
		const p2 = changes.find((c) => c.scopeType === "project");
		expect(p2).toMatchObject({ scopeId: "p2", lost: [] });
		expect(p2?.gained).toContain("deployment:create");
		expect(p2?.gained).not.toContain("envVars:read");
	});

	it("turning the engine on shows a narrower custom grant as a loss", () => {
		const row = memberRow("member", { accessedProjects: ["p1"] });
		const changes = changesFor("engine", row, [
			binding("viewer", "project", "p1"),
		]);
		// The mirror keeps the member role on p1, so the viewer grant adds nothing
		// and nothing is lost there.
		expect(changes.find((c) => c.scopeId === "p1")).toBeUndefined();
	});

	it("applying the flag fix shows a Deployer losing buttons the server already refused", () => {
		const changes = changesFor("flags", memberRow("member"), [
			binding("deployer", "project", "p1"),
		]);
		expect(changes).toHaveLength(1);
		const [flags] = changes;
		expect(flags?.scopeType).toBe("flags");
		expect(flags?.lost).toEqual(
			expect.arrayContaining([
				"envVars:read",
				"envVars:write",
				"domain:create",
			]),
		);
		expect(flags?.lost).not.toContain("deployment:create");
		expect(flags?.gained).toEqual([]);
	});

	it("applying the flag fix shows a Developer gaining what the legacy role hid", () => {
		const [flags] = changesFor("flags", memberRow("member"), [
			binding("developer", "environment", "e1"),
		]);
		expect(flags?.gained).toEqual(
			expect.arrayContaining([
				"service:create",
				"service:delete",
				"environment:create",
			]),
		);
	});

	it("a member with only legacy access sees no change from the flag fix", () => {
		const row = memberRow("member", { accessedProjects: ["p1"] });
		expect(
			changesFor("flags", row, [
				binding("@org", "project", "p1", { inherit: false }),
			]),
		).toEqual([]);
	});
});
