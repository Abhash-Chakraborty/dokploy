import type { DeploymentJob } from "./queue-types";

/**
 * Jobs with the same key replace each other while they wait: the same
 * application or compose. Previews are left alone, since each preview is its
 * own pull request.
 */
export const supersedeKey = (data: DeploymentJob): string | null => {
	if (data.applicationType === "application") {
		return `application:${data.applicationId}`;
	}
	if (data.applicationType === "compose") return `compose:${data.composeId}`;
	return null;
};

/** Which waiting jobs a new job replaces: same service, still waiting. */
export const pickSuperseded = <T extends { data: DeploymentJob }>(
	waiting: T[],
	incoming: DeploymentJob,
): T[] => {
	const key = supersedeKey(incoming);
	if (!key) return [];
	return waiting.filter((job) => supersedeKey(job.data) === key);
};

/** Whether a running build of the same service should be stopped for the new job. */
export const shouldStopRunning = (input: {
	incoming: DeploymentJob;
	active: { data: DeploymentJob }[];
	stopRunningBuild: boolean;
}) => {
	if (!input.stopRunningBuild) return false;
	const key = supersedeKey(input.incoming);
	if (!key) return false;
	return input.active.some((job) => supersedeKey(job.data) === key);
};

/** Average of the last few finished builds, in ms, or null without history. */
export const averageBuildMs = (
	rows: {
		status: string | null;
		startedAt: string | null;
		finishedAt: string | null;
	}[],
	sample = 5,
): number | null => {
	const durations = rows
		.filter((row) => row.status === "done" && row.startedAt && row.finishedAt)
		.map(
			(row) =>
				Date.parse(row.finishedAt as string) -
				Date.parse(row.startedAt as string),
		)
		.filter((ms) => Number.isFinite(ms) && ms > 0)
		.slice(0, sample);
	if (!durations.length) return null;
	return Math.round(durations.reduce((a, b) => a + b, 0) / durations.length);
};

/**
 * Rough time until a waiting job starts. Every build ahead is assumed to take
 * as long as this service's recent builds; `concurrency` builds run at once.
 */
export const estimateStartMs = (input: {
	position: number;
	activeElapsedMs: number[];
	concurrency: number;
	averageMs: number | null;
}): number | null => {
	if (input.averageMs === null) return null;
	const slots = Math.max(1, Math.floor(input.concurrency));
	const busy = input.activeElapsedMs.length >= slots;
	const firstFree = busy
		? Math.max(0, input.averageMs - Math.max(...input.activeElapsedMs))
		: 0;
	const rounds = Math.floor((Math.max(1, input.position) - 1) / slots);
	return firstFree + rounds * input.averageMs;
};
