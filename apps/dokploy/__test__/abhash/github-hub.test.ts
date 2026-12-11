import {
	detectFromFiles,
	envExampleKeys,
	exposedPort,
} from "@dokploy/server/services/abhash/github/hub";
import { describe, expect, it } from "vitest";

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

describe("exposedPort", () => {
	it("reads the last EXPOSE, which belongs to the final stage", () => {
		expect(
			exposedPort(
				"FROM node AS build\nEXPOSE 5173\nFROM nginx\nexpose 8080/tcp 443\n",
			),
		).toBe(8080);
	});

	it("ignores variables and missing lines", () => {
		expect(exposedPort("FROM node\nEXPOSE ${PORT}\n")).toBeNull();
		expect(exposedPort("FROM node\n")).toBeNull();
	});
});

describe("envExampleKeys", () => {
	it("lists keys once, skipping comments, blanks and export", () => {
		expect(
			envExampleKeys(
				"# database\nDATABASE_URL=postgres://x\n\nexport PORT=3000\nPORT=4000\nnot a key\n",
			),
		).toEqual(["DATABASE_URL", "PORT"]);
	});
});
