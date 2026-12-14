import { renameBeforeFirstDeploy } from "@dokploy/server/services/abhash/compose-rename";
import { describe, expect, it } from "vitest";

const fresh = {
	appName: "baumatching-ru6eu3",
	composeStatus: "idle",
	deployments: 0,
};

describe("renameBeforeFirstDeploy", () => {
	it("renames a service that was never deployed", () => {
		expect(renameBeforeFirstDeploy(fresh, "baumatching")).toBe("baumatching");
	});

	it("cleans the name the same way creation does", () => {
		expect(renameBeforeFirstDeploy(fresh, "  Bau Matching ")).toBe(
			"bau-matching",
		);
	});

	it("changes nothing when no name or the same name is sent", () => {
		expect(renameBeforeFirstDeploy(fresh, undefined)).toBeNull();
		expect(renameBeforeFirstDeploy(fresh, null)).toBeNull();
		expect(renameBeforeFirstDeploy(fresh, "baumatching-ru6eu3")).toBeNull();
	});

	it("refuses once the service has a deployment", () => {
		expect(() =>
			renameBeforeFirstDeploy({ ...fresh, deployments: 1 }, "baumatching"),
		).toThrow(/before the first deploy/);
	});

	it("refuses while a deploy runs or after one finished", () => {
		for (const composeStatus of ["running", "done", "error"]) {
			expect(() =>
				renameBeforeFirstDeploy({ ...fresh, composeStatus }, "baumatching"),
			).toThrow(/before the first deploy/);
		}
	});

	it("refuses names docker compose can't use as a project name", () => {
		for (const bad of ["", "   ", "-lead", "a/b", "a;rm", "name$x"]) {
			expect(() => renameBeforeFirstDeploy(fresh, bad)).toThrow();
		}
	});
});
