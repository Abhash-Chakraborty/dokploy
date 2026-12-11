import { execFileSync } from "node:child_process";
import { removeAppImagesCommand } from "@dokploy/server/services/abhash/cleanup/service-cleanup";
import { describe, expect, it } from "vitest";

const pattern = (appName: string) =>
	/grep -E '([^']+)'/.exec(removeAppImagesCommand(appName))?.[1] ?? "";

const matches = (appName: string, images: string[]) =>
	execFileSync("grep", ["-E", pattern(appName)], {
		input: `${images.join("\n")}\n`,
		encoding: "utf8",
	})
		.trim()
		.split("\n");

describe("app image cleanup", () => {
	it("matches the app's own images, local or in a registry", () => {
		expect(
			matches("shop-web-x1", [
				"shop-web-x1:latest",
				"reg.example.com/team/shop-web-x1:latest",
				"other-shop-web-x1:latest",
				"shop-web-x10:latest",
			]),
		).toEqual([
			"shop-web-x1:latest",
			"reg.example.com/team/shop-web-x1:latest",
		]);
	});

	it("treats dots in an app name literally", () => {
		expect(matches("a.b", ["a.b:latest", "axb:latest"])).toEqual([
			"a.b:latest",
		]);
	});
});
