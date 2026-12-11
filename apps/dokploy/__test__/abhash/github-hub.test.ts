import { describe, expect, it } from "vitest";
import { detectFromFiles } from "@dokploy/server/services/abhash/github/hub";

describe("detectFromFiles", () => {
	it("prefers a Dockerfile", () => {
		expect(
			detectFromFiles(["Dockerfile", "docker-compose.yml", "package.json"]),
		).toMatchObject({ kind: "application", buildType: "dockerfile" });
	});

	it("runs a compose file as a stack, keeping its exact name", () => {
		expect(detectFromFiles(["Compose.yaml", "README.md"])).toMatchObject({
			kind: "compose",
			composePath: "./Compose.yaml",
		});
	});

	it("falls back to Railpack", () => {
		expect(detectFromFiles(["package.json", "src"])).toMatchObject({
			kind: "application",
			buildType: "railpack",
		});
	});

	it("handles an empty repository", () => {
		expect(detectFromFiles([]).buildType).toBe("railpack");
	});
});
