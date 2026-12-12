import { describe, expect, it } from "vitest";
import { isStaleChunkError, shouldReload } from "@/lib/stale-chunk";

describe("isStaleChunkError", () => {
	it("knows the browser messages for a missing code file", () => {
		for (const message of [
			"error loading dynamically imported module: https://dokploy.saits.ai/assets/code-editor-abc.js",
			"Failed to fetch dynamically imported module: /assets/x.js",
			"Importing a module script failed.",
			"Unable to preload CSS for /assets/a.css",
		]) {
			expect(isStaleChunkError(new Error(message))).toBe(true);
		}
	});

	it("leaves other errors alone", () => {
		expect(
			isStaleChunkError(new Error("Cannot read properties of undefined")),
		).toBe(false);
		expect(isStaleChunkError(undefined)).toBe(false);
	});
});

describe("shouldReload", () => {
	it("reloads the first time and again after a minute", () => {
		expect(shouldReload(null, 1_000)).toBe(true);
		expect(shouldReload(1_000, 30_000)).toBe(false);
		expect(shouldReload(1_000, 62_000)).toBe(true);
		expect(shouldReload(Number.NaN, 5)).toBe(true);
	});
});
