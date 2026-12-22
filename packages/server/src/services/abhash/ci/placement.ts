import { busyScore, holdReason, type Pressure } from "../builds/placement";
import type { CiJobStatus } from "./decide";
import { type CiSize, type ServerShape, sizeMismatch } from "./sizes";

export type CiCandidate = {
	id: string;
	name: string;
	pressure: Pressure | null;
	running: number;
	shape?: ServerShape | null;
	/** Memory planned for the jobs running there, in GB. */
	reservedGb?: number;
	/**
	 * Memory free there right now, in GB, less what jobs started in the last
	 * minutes will still take; null when unknown.
	 */
	availableGb?: number | null;
};

/**
 * Share of a server's memory CI jobs may promise between them. The rest is
 * for Dokploy, its database and whatever else runs there: four 8 GB jobs on
 * a 31 GB server swapped until Playwright shards hit their timeout (15.12).
 * The build servers run little besides CI, so 90% goes to jobs: on a 31 GB
 * server that is 27 GB, nine 3 GB jobs. Jobs use far less than they promise
 * (1-1.5 GB each on 18.12), so the rest still covers Dokploy.
 */
export const CI_MEMORY_SHARE = 0.9;

/** Memory left free next to a new job, for Dokploy and builds on the server. */
export const CI_FREE_FLOOR_GB = 2;

const gb = (n: number) => `${Math.round(n * 10) / 10} GB`;

/**
 * Why a job doesn't fit next to the jobs running there, or null. `askGb` is
 * what the job is planned to use at its peak, not its size label. Two checks:
 * the planned peaks of all jobs stay within the CI share, and the memory
 * free right now covers this job's peak, so something else using memory on
 * the server (a deploy build) holds jobs back too.
 */
export const memoryWait = (
	c: Pick<CiCandidate, "name" | "shape" | "reservedGb" | "availableGb">,
	askGb: number,
): string | null => {
	const total = c.shape?.memoryGb;
	const reserved = c.reservedGb ?? 0;
	// Unknown size, or nothing running: a job bigger than the share may still run alone.
	if (!total || reserved === 0) return null;
	const budget = Math.floor(total * CI_MEMORY_SHARE);
	if (reserved + askGb > budget)
		return `Waiting for memory: jobs running on ${c.name} may use ${gb(reserved)} of ${budget} GB at their peak, this job up to ${gb(askGb)}`;
	const free = c.availableGb;
	if (free !== null && free !== undefined && free - askGb < CI_FREE_FLOOR_GB)
		return `Waiting for memory: ${c.name} has ${gb(Math.max(0, free))} free right now, this job may use up to ${gb(askGb)}`;
	return null;
};

/**
 * Load per core above which no further job starts next to running ones.
 * CPU limits are ceilings, not reservations: jobs share the cores, and a
 * job alone may use them all. Past this, more jobs only make each slower.
 */
export const CI_LOAD_LIMIT = 1.5;

/** Why the server's CPUs are too busy for one more job, or null. */
export const cpuWait = (
	c: Pick<CiCandidate, "name" | "pressure" | "running">,
): string | null =>
	c.running > 0 && c.pressure && c.pressure.loadPerCore > CI_LOAD_LIMIT
		? `Waiting for CPU: ${c.name} has a load of ${Math.round(c.pressure.loadPerCore * 10) / 10} per core`
		: null;

export type CiPlacement =
	| { target: string; name: string }
	/** `backfill`: a smaller job could still start while this one waits. */
	| { wait: string; backfill?: boolean }
	| { refuse: string };

/** How long a later, smaller job may start while an earlier one waits for memory. */
export const BACKFILL_GRACE_MS = 15 * 60_000;

/**
 * After a job had to wait: look at the next job, or stop. Smaller jobs may
 * pass one that waits for memory. Past the grace period they still may,
 * but only into the memory left once the waiting job's share is set aside
 * ("reserve"), so it starts as soon as running jobs end and isn't starved.
 * Stopping the whole queue instead ran one job at a time behind a big one
 * (22.12).
 */
export const afterWait = (input: {
	backfill: boolean;
	firstWaitingQueuedAt: string;
	now?: number;
}): "next" | "reserve" | "stop" => {
	if (!input.backfill) return "stop";
	const waited =
		(input.now ?? Date.now()) - Date.parse(input.firstWaitingQueuedAt);
	return waited > BACKFILL_GRACE_MS ? "reserve" : "next";
};

/**
 * The least busy allowed server with a free CI slot, why the job waits, or
 * why no allowed server could ever run a job of this size.
 */
export const pickCiTarget = (input: {
	candidates: CiCandidate[];
	maxPerServer: number;
	maxTotal: number;
	/** A server to take when it fits: one with this repository's warm daemon. */
	prefer?: string | null;
	/** Memory the job is planned with; the size label's when not given. */
	planGb?: number | null;
	size?:
		| (Pick<CiSize, "cpus" | "memoryGb" | "arch" | "label"> &
				Partial<Pick<CiSize, "platform">>)
		| null;
}): CiPlacement => {
	const { maxPerServer, maxTotal, size } = input;
	if (input.candidates.length === 0)
		return { wait: "No server is allowed to run CI jobs" };
	const candidates = size
		? input.candidates.filter((c) => !sizeMismatch(size, c.shape ?? null))
		: input.candidates;
	if (size && candidates.length === 0) {
		const first = input.candidates[0] as CiCandidate;
		const asked = [
			size.platform === "android"
				? "Android emulator jobs"
				: size.platform === "macos"
					? "macOS jobs"
					: null,
			size.label ?? `${size.cpus} CPUs`,
			size.arch ? `on ${size.arch}` : null,
		]
			.filter(Boolean)
			.join(" ");
		return {
			refuse: `No CI server can run ${asked}: ${first.name}${input.candidates.length > 1 ? " and the others" : ""} can't, ${sizeMismatch(size, first.shape ?? null)}`,
		};
	}
	const total = input.candidates.reduce((sum, c) => sum + c.running, 0);
	if (total >= maxTotal) return { wait: `All ${maxTotal} CI slots are in use` };
	const withRoom = candidates.filter((c) => c.running < maxPerServer);
	if (withRoom.length === 0)
		return {
			wait:
				candidates.length < input.candidates.length
					? "Every server that fits this size is running as many jobs as it may"
					: "Every CI server is running as many jobs as it may",
		};
	const askGb = input.planGb ?? size?.memoryGb ?? null;
	const fitting =
		askGb !== null ? withRoom.filter((c) => !memoryWait(c, askGb)) : withRoom;
	if (fitting.length === 0)
		return {
			wait: memoryWait(withRoom[0] as CiCandidate, askGb ?? 0) as string,
			backfill: true,
		};
	const healthy = fitting.filter((c) => !holdReason(c.pressure));
	if (healthy.length === 0) {
		const first = fitting[0] as CiCandidate;
		return {
			wait: `Waiting for room: ${first.name}: ${holdReason(first.pressure)}`,
		};
	}
	const cool = healthy.filter((c) => !cpuWait(c));
	if (cool.length === 0)
		return { wait: cpuWait(healthy[0] as CiCandidate) as string };
	const preferred = input.prefer
		? cool.find((c) => c.id === input.prefer)
		: undefined;
	if (preferred) return { target: preferred.id, name: preferred.name };
	const best = cool
		.map((c) => ({ c, score: busyScore(c.pressure, c.running) }))
		.sort((a, b) => a.score - b.score)[0]?.c as CiCandidate;
	return { target: best.id, name: best.name };
};

/** Why a repository's next job must wait for its own running jobs, or null. */
export const repoLimitReason = (input: {
	repo: string;
	running: number;
	limit: number | null;
}): string | null =>
	input.limit !== null && input.running >= input.limit
		? `${input.repo} already runs ${input.running} job${input.running === 1 ? "" : "s"}, its limit`
		: null;

/** How many warm runners to start (positive) or remove (negative) on a server. */
export const warmPoolDelta = (input: {
	wanted: number;
	idle: number;
	running: number;
	maxPerServer: number;
}): number => {
	if (input.idle > input.wanted) return input.wanted - input.idle;
	// A warm runner only helps while the server can take a job, so a full
	// server gets no new ones; the ones it has stay for the next free slot.
	const room = Math.max(0, input.maxPerServer - input.running);
	return Math.max(0, Math.min(input.wanted, room) - input.idle);
};

const IDLE_LIMIT_MS = 15 * 60_000;
const MISSING_GRACE_MS = 2 * 60_000;

/** Dokploy closed these records on its own; GitHub may still want a runner. */
export const TAKEN_REASON = "Another runner took this job";
export const FINISHED_FIRST_REASON =
	"The job finished before this runner picked it up";
export const IDLE_REASON = "No job reached the runner within 15 minutes";

/** The sweep guessed this; a later result from GitHub replaces it. */
export const RUNNER_GONE_REASON =
	"The runner stopped before GitHub reported a result";

/** Whether the sweep stops an active runner, and how the job ends. */
export const sweepVerdict = (input: {
	job: {
		status: CiJobStatus;
		startedAt: string | null;
		launchedAt: string | null;
	};
	now: number;
	timeoutMinutes: number;
	/** Whether the runner container is there; null when the server didn't answer. */
	runnerPresent: boolean | null;
}): { status: CiJobStatus; reason: string } | null => {
	const { job, now, timeoutMinutes, runnerPresent } = input;
	const since = (iso: string | null) => (iso ? now - Date.parse(iso) : 0);
	if (
		job.status === "running" &&
		since(job.startedAt) > timeoutMinutes * 60_000
	)
		return {
			status: "timed_out",
			reason: `Timed out: stopped after ${timeoutMinutes} minutes`,
		};
	if (job.status === "waiting" && since(job.launchedAt) > IDLE_LIMIT_MS)
		return {
			status: "cancelled",
			reason: IDLE_REASON,
		};
	if (runnerPresent === false && since(job.launchedAt) > MISSING_GRACE_MS)
		return {
			status: "error",
			reason: RUNNER_GONE_REASON,
		};
	return null;
};

export const START_RETRY_REASON = "Retrying: the runner didn't start a job";

/**
 * A runner that never got its job running: launched (waiting) past the
 * start limit, its Docker daemon gone, or stuck mid-launch. The first time
 * it gets a fresh runner, after that the job ends with the reason.
 */
export const startVerdict = (input: {
	job: {
		status: CiJobStatus;
		launchedAt: string | null;
		queuedAt: string;
		attempts: number;
	};
	now: number;
	startMinutes: number;
	/** Whether the job's Docker daemon is there; null when not known or not used. */
	daemonPresent: boolean | null;
	maxStarts?: number;
}):
	| { action: "retry"; reason: string }
	| { action: "fail"; status: CiJobStatus; reason: string }
	| null => {
	const { job, now, startMinutes, daemonPresent } = input;
	const since = (iso: string | null) => (iso ? now - Date.parse(iso) : 0);
	let why: string | null = null;
	if (job.status === "waiting") {
		if (daemonPresent === false && since(job.launchedAt) > MISSING_GRACE_MS)
			why = "its Docker daemon stopped";
		else if (since(job.launchedAt) > startMinutes * 60_000)
			why = `no job reached it within ${startMinutes} minutes`;
	} else if (
		job.status === "starting" &&
		since(job.launchedAt ?? job.queuedAt) > (startMinutes + 5) * 60_000
	) {
		why = "starting it took too long";
	}
	if (!why) return null;
	if (job.attempts < (input.maxStarts ?? 2))
		return { action: "retry", reason: `${START_RETRY_REASON}: ${why}` };
	return {
		action: "fail",
		status: "error",
		reason: `The runner never started the job after ${job.attempts} tries: ${why}`,
	};
};

/**
 * How long a job waits before its next try after a runner didn't start:
 * 30 s, then doubling up to 10 minutes. A job is never given up for that;
 * only the queue time limit ends it, as GitHub would keep it queued.
 */
export const retryDelayMs = (attempts: number): number =>
	Math.min(10 * 60_000, 30_000 * 2 ** Math.max(0, attempts - 1));

/** After this many tries without a runner, someone is told (once). */
export const ALERT_AFTER_TRIES = 3;

/**
 * A slot for a cold launch whose own id another job holds: GitHub gave the
 * runner started for this job to a different job, which still runs there.
 * Reusing the id collides with that runner's network, and the cleanup after
 * the failed launch would remove the other job's runner. Null: use the id.
 */
export const freeSlotFor = (
	jobId: string,
	attempt: number,
	held: Set<string>,
): string | null => {
	if (!held.has(jobId)) return null;
	for (let i = attempt; i < attempt + 50; i++) {
		const slot = `${jobId}${i}`;
		if (slot.length <= 20 && !held.has(slot)) return slot;
	}
	throw new Error(`No free CI slot for job ${jobId}`);
};
