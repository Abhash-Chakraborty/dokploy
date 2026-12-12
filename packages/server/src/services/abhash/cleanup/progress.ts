import type { CleanupCategory, CleanupStepEvent } from "./pressure";

export type CleanupStepStatus =
	| "waiting"
	| "running"
	| "done"
	| "failed"
	| "skipped";

export type CleanupStep = {
	category: CleanupCategory;
	status: CleanupStepStatus;
	freedBytes: number;
	/** Why a step failed, or why it was skipped. */
	message?: string;
	startedAt?: string;
	finishedAt?: string;
};

/**
 * A manual cleanup's state, kept on its job row while it runs so the
 * dialog can be closed and opened again without losing track of it.
 */
export type CleanupProgress = {
	finished: boolean;
	steps: CleanupStep[];
	threshold: number | null;
	diskBefore: number | null;
	diskNow: number | null;
	freedBytes: number;
	/** The cleanup history row, once the run is recorded. */
	runId?: string;
	status?: "done" | "failed";
	/** Set when the run failed before or outside a step, e.g. no SSH. */
	error?: string | null;
};

export const initialCleanupProgress = (
	order: CleanupCategory[],
	threshold: number | null,
): CleanupProgress => ({
	finished: false,
	steps: order.map((category) => ({
		category,
		status: "waiting",
		freedBytes: 0,
	})),
	threshold,
	diskBefore: null,
	diskNow: null,
	freedBytes: 0,
});

const sumFreed = (steps: CleanupStep[]) =>
	steps.reduce((sum, step) => sum + step.freedBytes, 0);

/** Pure: returns a new state with one event applied. */
export const applyCleanupEvent = (
	progress: CleanupProgress,
	event: CleanupStepEvent,
	now: Date = new Date(),
): CleanupProgress => {
	const at = now.toISOString();
	if (event.type === "measured") {
		return {
			...progress,
			diskBefore: event.disk.percent,
			diskNow: event.disk.percent,
		};
	}
	const steps = progress.steps.map((step): CleanupStep => {
		if (step.category !== event.category) return step;
		switch (event.type) {
			case "running":
				return { ...step, status: "running", startedAt: at };
			case "finished":
				return {
					...step,
					status: event.error ? "failed" : "done",
					freedBytes: event.freedBytes,
					finishedAt: at,
					...(event.error ? { message: event.error } : {}),
				};
			case "skipped":
				return {
					...step,
					status: "skipped",
					message: event.reason,
					finishedAt: at,
				};
			default:
				return step;
		}
	});
	return {
		...progress,
		steps,
		freedBytes: sumFreed(steps),
		diskNow: event.type === "finished" ? event.disk.percent : progress.diskNow,
	};
};

/** Steps that never got a turn, because the run stopped, end as skipped. */
export const finishCleanupProgress = (
	progress: CleanupProgress,
	result: {
		status: "done" | "failed";
		runId?: string;
		error?: string | null;
		diskAfter?: number | null;
	},
	now: Date = new Date(),
): CleanupProgress => {
	const at = now.toISOString();
	const steps = progress.steps.map(
		(step): CleanupStep =>
			step.status === "waiting" || step.status === "running"
				? {
						...step,
						status: step.status === "running" ? "failed" : "skipped",
						message:
							step.status === "running" ? "Stopped mid-step" : "Not started",
						finishedAt: at,
					}
				: step,
	);
	return {
		...progress,
		steps,
		finished: true,
		status: result.status,
		runId: result.runId,
		error: result.error ?? null,
		diskNow: result.diskAfter ?? progress.diskNow,
		freedBytes: sumFreed(steps),
	};
};

/** Share of steps that are over, for the job's progress bar. */
export const cleanupPercent = (progress: CleanupProgress) => {
	if (progress.finished) return 100;
	const total = progress.steps.length;
	if (total === 0) return 0;
	const over = progress.steps.filter(
		(step) =>
			step.status === "done" ||
			step.status === "failed" ||
			step.status === "skipped",
	).length;
	return Math.round((over / total) * 100);
};

export const runningStep = (progress: CleanupProgress) =>
	progress.steps.find((step) => step.status === "running") ?? null;
