import {
	type CleanupCategory,
	type CleanupStepEvent,
	type DiskReading,
	runCleanupSteps,
} from "@dokploy/server/services/abhash/cleanup/pressure";
import {
	applyCleanupEvent,
	type CleanupProgress,
	cleanupPercent,
	finishCleanupProgress,
	initialCleanupProgress,
	runningStep,
} from "@dokploy/server/services/abhash/cleanup/progress";
import { describe, expect, it } from "vitest";

const GB = 1024 ** 3;
const disk = (percent: number): DiskReading => ({
	usedBytes: percent * GB,
	totalBytes: 100 * GB,
	percent,
});

const ORDER: CleanupCategory[] = ["buildCache", "images", "ciCaches", "logs"];

/** Runs the steps on a fake disk and folds every event into the state. */
const follow = async (options: {
	start: number;
	drops: Partial<Record<CleanupCategory, number>>;
	fail?: Partial<Record<CleanupCategory, string>>;
	trigger?: "manual" | "pressure";
	signal?: AbortSignal;
	onExec?: (category: CleanupCategory) => void;
}) => {
	let percent = options.start;
	let state = initialCleanupProgress(ORDER, 85);
	const events: CleanupStepEvent[] = [];
	const snapshots: CleanupProgress[] = [];
	await runCleanupSteps({
		trigger: options.trigger ?? "manual",
		threshold: 85,
		order: ORDER,
		signal: options.signal,
		measure: async () => disk(percent),
		exec: async (category) => {
			options.onExec?.(category);
			percent -= options.drops[category] ?? 0;
			const message = options.fail?.[category];
			if (message) throw new Error(message);
		},
		onEvent: (event) => {
			events.push(event);
			state = applyCleanupEvent(state, event);
			snapshots.push(state);
		},
	});
	return { state, events, snapshots };
};

describe("cleanup step events", () => {
	it("reports each step as it starts and ends, with what it freed", async () => {
		const { events } = await follow({
			start: 90,
			drops: { buildCache: 2, images: 1 },
		});
		expect(events.map((event) => event.type)).toEqual([
			"measured",
			"running",
			"finished",
			"running",
			"finished",
			"running",
			"finished",
			"running",
			"finished",
		]);
		expect(events[2]).toMatchObject({
			type: "finished",
			category: "buildCache",
			freedBytes: 2 * GB,
			disk: { percent: 88 },
		});
	});

	it("says why a step was skipped", async () => {
		const { events } = await follow({ start: 60, drops: {} });
		expect(events).toContainEqual({
			type: "skipped",
			category: "ciCaches",
			reason: "Only while the disk is over 85%",
		});

		const pressure = await follow({
			start: 90,
			drops: { buildCache: 10 },
			trigger: "pressure",
		});
		const skipped = pressure.events.filter((e) => e.type === "skipped");
		expect(skipped.map((e) => e.category)).toEqual([
			"images",
			"ciCaches",
			"logs",
		]);
		expect(skipped[0]).toMatchObject({ reason: "Disk already under 85%" });
	});

	it("keeps the error on the step that failed and goes on", async () => {
		const { state } = await follow({
			start: 90,
			drops: { images: 3 },
			fail: { buildCache: "Cannot connect to the Docker daemon" },
		});
		expect(state.steps.map((step) => step.status)).toEqual([
			"failed",
			"done",
			"done",
			"done",
		]);
		expect(state.steps[0]?.message).toBe("Cannot connect to the Docker daemon");
		expect(state.steps[1]?.message).toBeUndefined();
		expect(state.freedBytes).toBe(3 * GB);
	});

	it("stops between steps once aborted", async () => {
		const controller = new AbortController();
		const { state, events } = await follow({
			start: 90,
			drops: {},
			signal: controller.signal,
			onExec: (category) => {
				if (category === "images") controller.abort();
			},
		});
		expect(state.steps.map((step) => step.status)).toEqual([
			"done",
			"done",
			"skipped",
			"skipped",
		]);
		expect(events.at(-1)).toMatchObject({ type: "skipped", reason: "Stopped" });
	});

	it("reports why a run stopped early", async () => {
		const controller = new AbortController();
		const outcome = await runCleanupSteps({
			trigger: "manual",
			threshold: 85,
			order: ["buildCache", "images"],
			signal: controller.signal,
			measure: async () => disk(90),
			exec: async () => {
				controller.abort(new Error("Timed out"));
			},
		});
		expect(outcome.ran).toEqual(["buildCache"]);
		expect(outcome.stopped).toBe("Timed out");
		expect(outcome.errors).toEqual(["Stopped: Timed out"]);
	});

	it("never lets a broken listener stop the cleanup", async () => {
		const ran: CleanupCategory[] = [];
		const outcome = await runCleanupSteps({
			trigger: "manual",
			threshold: 85,
			order: ["buildCache", "images"],
			measure: async () => disk(90),
			exec: async (category) => {
				ran.push(category);
			},
			onEvent: () => {
				throw new Error("database gone");
			},
		});
		expect(ran).toEqual(["buildCache", "images"]);
		expect(outcome.errors).toEqual([]);
	});
});

describe("cleanup progress state", () => {
	it("starts with every step waiting", () => {
		const state = initialCleanupProgress(ORDER, 80);
		expect(state.finished).toBe(false);
		expect(state.threshold).toBe(80);
		expect(state.steps.every((step) => step.status === "waiting")).toBe(true);
		expect(cleanupPercent(state)).toBe(0);
		expect(runningStep(state)).toBeNull();
	});

	it("marks the running step with a start time and the disk as it drops", async () => {
		const { snapshots } = await follow({ start: 90, drops: { buildCache: 4 } });
		const measured = snapshots[0];
		expect(measured?.diskBefore).toBe(90);
		const first = snapshots[1];
		expect(runningStep(first as CleanupProgress)?.category).toBe("buildCache");
		expect(first?.steps[0]?.startedAt).toBeTypeOf("string");
		const second = snapshots[2];
		expect(second?.steps[0]?.finishedAt).toBeTypeOf("string");
		expect(second?.diskNow).toBe(86);
		expect(cleanupPercent(second as CleanupProgress)).toBe(25);
	});

	it("is pure: an event never changes the state it was applied to", () => {
		const before = initialCleanupProgress(ORDER, 85);
		const after = applyCleanupEvent(before, {
			type: "running",
			category: "images",
		});
		expect(before.steps[1]?.status).toBe("waiting");
		expect(after.steps[1]?.status).toBe("running");
	});

	it("ends steps that never ran as skipped and a cut-off step as failed", () => {
		let state = initialCleanupProgress(ORDER, 85);
		state = applyCleanupEvent(state, { type: "measured", disk: disk(91) });
		state = applyCleanupEvent(state, {
			type: "running",
			category: "buildCache",
		});
		const done = finishCleanupProgress(state, {
			status: "failed",
			runId: "run-1",
			error: "Dokploy restarted",
		});
		expect(done.finished).toBe(true);
		expect(done.status).toBe("failed");
		expect(done.runId).toBe("run-1");
		expect(done.error).toBe("Dokploy restarted");
		expect(done.steps.map((step) => [step.status, step.message])).toEqual([
			["failed", "Stopped mid-step"],
			["skipped", "Not started"],
			["skipped", "Not started"],
			["skipped", "Not started"],
		]);
		expect(cleanupPercent(done)).toBe(100);
	});

	it("keeps a run-level error apart from step errors", () => {
		const done = finishCleanupProgress(initialCleanupProgress(ORDER, 85), {
			status: "failed",
			error: "Could not read the disk usage",
		});
		expect(done.error).toBe("Could not read the disk usage");
		expect(done.steps.some((step) => step.status === "failed")).toBe(false);
	});
});
