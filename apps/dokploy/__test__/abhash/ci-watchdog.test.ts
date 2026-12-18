import {
	runPassWithWatchdog,
	StalePassError,
} from "@dokploy/server/services/abhash/ci/watchdog";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("runPassWithWatchdog", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.spyOn(console, "error").mockImplementation(() => {});
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("returns the pass result when it finishes", async () => {
		const outcome = await runPassWithWatchdog("pump", 1_000, async (step) => {
			step("one");
			return 42;
		});
		expect(outcome).toEqual({ ok: true, value: 42 });
	});

	it("gives up a pass stuck on one step and names the step", async () => {
		const outcome = runPassWithWatchdog(
			"pump",
			60_000,
			async (step) => {
				step("probing the CI servers");
				await new Promise(() => {});
			},
			{ checkMs: 1_000 },
		);
		await vi.advanceTimersByTimeAsync(61_000);
		await expect(outcome).resolves.toMatchObject({
			ok: false,
			step: "probing the CI servers",
		});
		expect(console.error).toHaveBeenCalledWith(
			expect.stringContaining('stuck at "probing the CI servers"'),
		);
	});

	it("keeps a slow pass alive while its steps make progress", async () => {
		const outcome = runPassWithWatchdog(
			"poller",
			60_000,
			async (step) => {
				for (let i = 0; i < 5; i++) {
					step(`repo ${i}`);
					await new Promise((r) => setTimeout(r, 40_000));
				}
				return "done";
			},
			{ checkMs: 1_000 },
		);
		await vi.advanceTimersByTimeAsync(5 * 40_000 + 1_000);
		await expect(outcome).resolves.toEqual({ ok: true, value: "done" });
	});

	it("stops an abandoned pass at its next step", async () => {
		let release: () => void = () => {};
		let reachedNextStep = false;
		let thrown: unknown;
		const outcome = runPassWithWatchdog(
			"pump",
			60_000,
			async (step) => {
				step("launch");
				await new Promise<void>((r) => {
					release = r;
				});
				try {
					step("next job");
					reachedNextStep = true;
				} catch (error) {
					thrown = error;
					throw error;
				}
			},
			{ checkMs: 1_000 },
		);
		await vi.advanceTimersByTimeAsync(61_000);
		await expect(outcome).resolves.toMatchObject({ ok: false });
		release();
		await vi.advanceTimersByTimeAsync(0);
		expect(reachedNextStep).toBe(false);
		expect(thrown).toBeInstanceOf(StalePassError);
	});

	it("passes real errors through", async () => {
		await expect(
			runPassWithWatchdog("pump", 1_000, async () => {
				throw new Error("boom");
			}),
		).rejects.toThrow("boom");
	});
});
