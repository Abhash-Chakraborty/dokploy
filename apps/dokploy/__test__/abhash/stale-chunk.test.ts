import { afterEach, describe, expect, it, vi } from "vitest";
import {
	isStaleChunkError,
	reloadForStaleChunk,
	shouldReload,
} from "@/lib/stale-chunk";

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

describe("reloadForStaleChunk", () => {
	const stubWindow = (storage: {
		getItem: (key: string) => string | null;
		setItem: (key: string, value: string) => void;
	}) => {
		const reload = vi.fn();
		vi.stubGlobal("window", { sessionStorage: storage, location: { reload } });
		return reload;
	};

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("reloads once and records the guard", () => {
		const store = new Map<string, string>();
		const reload = stubWindow({
			getItem: (key) => store.get(key) ?? null,
			setItem: (key, value) => {
				store.set(key, value);
			},
		});
		expect(reloadForStaleChunk()).toBe(true);
		expect(reloadForStaleChunk()).toBe(false);
		expect(reload).toHaveBeenCalledTimes(1);
	});

	it("never reloads when sessionStorage can't hold the guard", () => {
		const reload = stubWindow({
			getItem: () => null,
			setItem: () => {
				throw new DOMException("quota", "QuotaExceededError");
			},
		});
		expect(reloadForStaleChunk()).toBe(false);
		expect(reloadForStaleChunk()).toBe(false);
		expect(reload).not.toHaveBeenCalled();
	});

	it("never reloads when sessionStorage can't be read", () => {
		const reload = stubWindow({
			getItem: () => {
				throw new DOMException("denied", "SecurityError");
			},
			setItem: () => {},
		});
		expect(reloadForStaleChunk()).toBe(false);
		expect(reload).not.toHaveBeenCalled();
	});
});
