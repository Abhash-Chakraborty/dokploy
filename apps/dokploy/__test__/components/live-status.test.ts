import { describe, expect, it } from "vitest";
import {
	ageInSeconds,
	deriveLiveState,
	serviceStatus,
	stateFromCount,
} from "@/components/shared/live-status";

const task = (state: string, currentState: string, error = "") => ({
	name: "svc.1",
	state,
	currentState,
	error,
});

describe("deriveLiveState", () => {
	it("reports a crash loop even though the deploy finished", () => {
		const state = deriveLiveState(
			[
				task("ready", "Assigned less than a second ago"),
				task("shutdown", "Failed 5 seconds ago", '"task: non-zero exit (1)"'),
				task("shutdown", "Failed 11 seconds ago", '"task: non-zero exit (1)"'),
			],
			"done",
		);
		expect(state.tone).toBe("failed");
		expect(state.detail).toBe("task: non-zero exit (1)");
	});

	it("is running when every slot runs and nothing crashed lately", () => {
		expect(
			deriveLiveState(
				[
					task("running", "Running 32 minutes ago"),
					task("shutdown", "Shutdown 2 hours ago"),
				],
				"done",
			),
		).toEqual({ tone: "running", label: "Running" });
	});

	it("counts replicas", () => {
		expect(
			deriveLiveState(
				[
					task("running", "Running 3 minutes ago"),
					task("running", "Starting 2 seconds ago"),
				],
				"done",
			).label,
		).toBe("Deploying");
		expect(
			deriveLiveState(
				[
					task("running", "Running 3 minutes ago"),
					task("running", "Running 3 minutes ago"),
				],
				"done",
			).label,
		).toBe("Running · 2/2");
	});

	it("ignores old crashes and normal redeploy shutdowns", () => {
		expect(
			deriveLiveState(
				[
					task("running", "Running 2 hours ago"),
					task("shutdown", "Failed 3 hours ago", '"task: non-zero exit (1)"'),
					task("shutdown", "Shutdown 2 hours ago"),
				],
				"done",
			).tone,
		).toBe("running");
	});

	it("is stopped when nothing is wanted, and deploying while a deploy runs", () => {
		expect(
			deriveLiveState([task("shutdown", "Shutdown 2 hours ago")], "idle").tone,
		).toBe("stopped");
		expect(deriveLiveState([], "idle").tone).toBe("never");
		expect(deriveLiveState([], "error").tone).toBe("failed");
		expect(deriveLiveState([], "running").tone).toBe("deploying");
	});
});

describe("serviceStatus", () => {
	it("uses one word per state, from live counts or the stored status", () => {
		expect(serviceStatus(stateFromCount(undefined, "idle"))).toBe("never");
		expect(serviceStatus(stateFromCount(undefined, "done"))).toBe("stopped");
		expect(
			serviceStatus(
				stateFromCount({ running: 0, desired: 0, restarting: 0 }, "done"),
			),
		).toBe("stopped");
		expect(
			serviceStatus(
				stateFromCount({ running: 1, desired: 1, restarting: 0 }, "done"),
			),
		).toBe("running");
		expect(
			serviceStatus(
				stateFromCount({ running: 0, desired: 1, restarting: 0 }, "done"),
			),
		).toBe("failed");
		expect(serviceStatus("running")).toBe("deploying");
		expect(serviceStatus("error")).toBe("failed");
		expect(serviceStatus(null)).toBe("never");
	});
});

describe("ageInSeconds", () => {
	it("reads docker's relative times", () => {
		expect(ageInSeconds("Failed less than a second ago")).toBe(0);
		expect(ageInSeconds("Failed 5 seconds ago")).toBe(5);
		expect(ageInSeconds("Running 32 minutes ago")).toBe(1920);
		expect(ageInSeconds("Running about an hour ago")).toBe(3600);
		expect(ageInSeconds("Running 2 days ago")).toBe(172_800);
	});
});
