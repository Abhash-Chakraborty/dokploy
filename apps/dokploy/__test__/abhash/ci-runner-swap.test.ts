import {
	attributeRunner,
	type CiJob,
	findCiJob,
	insertCiJob,
	listCiJobs,
	moveRunner,
	patchCiJobByRunner,
	RUNNER_TOOK_OTHER_JOB_REASON,
} from "@dokploy/server/services/abhash/ci/jobs";
import {
	IDLE_REASON,
	RUNNER_GONE_REASON,
	TAKEN_REASON,
} from "@dokploy/server/services/abhash/ci/placement";
import {
	type ApiJob,
	REQUEUE_GRACE_MS,
	selectPollActions,
	shouldRequeue,
} from "@dokploy/server/services/abhash/ci/poll";
import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@dokploy/server/services/abhash/flags", () => ({
	getSetting: async (key: string, fallback: unknown) =>
		settings.has(key) ? structuredClone(settings.get(key)) : fallback,
	setSetting: async (key: string, value: unknown) => {
		settings.set(key, structuredClone(value));
	},
	isFlagEnabled: async () => false,
}));

const T0 = "2026-12-14T21:29:00.000Z";

const row = (id: string, patch: Partial<CiJob> = {}): CiJob => ({
	id,
	organizationId: "org",
	githubId: "gh",
	repo: "acme/app",
	runId: 10,
	workflow: "Checks",
	name: `vitest ${id}`,
	branch: "main",
	url: null,
	status: "queued",
	reason: null,
	target: null,
	targetName: null,
	runnerName: null,
	cacheVolume: null,
	labels: ["self-hosted", "dokploy"],
	attempts: 0,
	queuedAt: T0,
	launchedAt: null,
	startedAt: null,
	finishedAt: null,
	...patch,
});

// A runner Dokploy launched for a job and that hasn't taken anything yet.
const waitingFor = (id: string, patch: Partial<CiJob> = {}) =>
	row(id, {
		status: "waiting",
		target: "server-1",
		targetName: "build",
		runnerName: `dokploy-${id}-1`,
		cacheVolume: `cache-${id}`,
		attempts: 1,
		launchedAt: T0,
		...patch,
	});

const apiJob = (patch: Partial<ApiJob> = {}): ApiJob => ({
	id: 1,
	run_id: 10,
	status: "queued",
	labels: ["self-hosted", "dokploy"],
	runner_name: null,
	name: "vitest",
	workflow_name: "Checks",
	...patch,
});

const byId = (jobs: CiJob[], id: string) =>
	jobs.find((j) => j.id === id) as CiJob;

describe("a runner that took the other matrix job", () => {
	it("swaps runners when both jobs had one", () => {
		// vitest 1/2 (job 1) and 2/2 (job 2) each got a runner; GitHub gave
		// job 2 to the runner started for job 1.
		const { jobs, from, requeued } = moveRunner(
			[waitingFor("1"), waitingFor("2", { attempts: 2 })],
			{ runnerName: "dokploy-1-1", jobId: "2", fresh: row("2") },
		);
		expect(from?.id).toBe("1");
		expect(requeued).toBe(false);
		const two = byId(jobs, "2");
		expect(two).toMatchObject({
			status: "waiting",
			runnerName: "dokploy-1-1",
			cacheVolume: "cache-1",
			// The containers are still named after job 1.
			slot: "1",
			// The record keeps its own count, so job 2's next runner name is new.
			attempts: 2,
			name: "vitest 2",
		});
		const one = byId(jobs, "1");
		expect(one).toMatchObject({
			status: "waiting",
			runnerName: "dokploy-2-1",
			cacheVolume: "cache-2",
			slot: "2",
			attempts: 1,
		});
		expect(jobs).toHaveLength(2);
	});

	it("queues the job a runner was started for when the taken job had none", () => {
		const { jobs, requeued } = moveRunner(
			[waitingFor("1", { slot: "warm-3" }), row("2")],
			{ runnerName: "dokploy-1-1", jobId: "2", fresh: row("2") },
		);
		expect(requeued).toBe(true);
		expect(byId(jobs, "2")).toMatchObject({
			runnerName: "dokploy-1-1",
			// A warm runner keeps the slot it was started in.
			slot: "warm-3",
			target: "server-1",
		});
		expect(byId(jobs, "1")).toMatchObject({
			status: "queued",
			reason: RUNNER_TOOK_OTHER_JOB_REASON,
			runnerName: null,
			target: null,
			slot: null,
			launchedAt: null,
			attempts: 1,
		});
	});

	it("reopens a record that was closed as taken by another runner", () => {
		const { jobs } = moveRunner(
			[
				waitingFor("1"),
				row("2", {
					status: "skipped",
					reason: TAKEN_REASON,
					finishedAt: T0,
				}),
			],
			{ runnerName: "dokploy-1-1", jobId: "2", fresh: row("2") },
		);
		expect(byId(jobs, "2")).toMatchObject({
			status: "waiting",
			finishedAt: null,
			runnerName: "dokploy-1-1",
		});
		expect(byId(jobs, "1").status).toBe("queued");
	});

	it("adds a record for a job Dokploy never saw queued", () => {
		const { jobs } = moveRunner([waitingFor("1")], {
			runnerName: "dokploy-1-1",
			jobId: "2",
			fresh: row("2"),
		});
		expect(jobs.map((j) => j.id).sort()).toEqual(["1", "2"]);
		expect(byId(jobs, "2").runnerName).toBe("dokploy-1-1");
	});

	it("leaves a runner that runs its own job, and finished records, alone", () => {
		const own = [waitingFor("1")];
		expect(
			moveRunner(own, {
				runnerName: "dokploy-1-1",
				jobId: "1",
				fresh: row("1"),
			}).from,
		).toBeNull();
		const done = [waitingFor("1", { status: "succeeded", finishedAt: T0 })];
		const result = moveRunner(done, {
			runnerName: "dokploy-1-1",
			jobId: "2",
			fresh: row("2"),
		});
		expect(result.from).toBeNull();
		expect(result.jobs).toBe(done);
	});

	it("moves a runner the sweep thought gone", () => {
		const { jobs } = moveRunner(
			[
				waitingFor("1", {
					status: "error",
					reason: RUNNER_GONE_REASON,
					finishedAt: T0,
				}),
			],
			{ runnerName: "dokploy-1-1", jobId: "2", fresh: row("2") },
		);
		expect(byId(jobs, "2")).toMatchObject({
			status: "error",
			reason: RUNNER_GONE_REASON,
		});
		expect(byId(jobs, "1").status).toBe("queued");
	});
});

describe("job store", () => {
	beforeEach(() => settings.clear());

	it("moves the runner and keeps every job covered", async () => {
		await insertCiJob(waitingFor("1"));
		await insertCiJob(row("2"));
		await attributeRunner({
			runnerName: "dokploy-1-1",
			jobId: "2",
			fresh: row("2"),
		});
		const jobs = await listCiJobs();
		// Every job is either running on a runner or waiting for one.
		for (const j of jobs)
			expect(j.status === "queued" || j.runnerName !== null).toBe(true);
		expect((await findCiJob("2"))?.runnerName).toBe("dokploy-1-1");
		expect((await findCiJob("1"))?.status).toBe("queued");
	});

	it("finishes a launch on the record that holds the runner now", async () => {
		await insertCiJob(waitingFor("1", { status: "starting" }));
		await insertCiJob(row("2"));
		await attributeRunner({
			runnerName: "dokploy-1-1",
			jobId: "2",
			fresh: row("2"),
		});
		await patchCiJobByRunner("dokploy-1-1", (j) =>
			j.status === "starting" ? { status: "waiting" } : null,
		);
		expect((await findCiJob("2"))?.status).toBe("waiting");
		expect((await findCiJob("1"))?.status).toBe("queued");
	});
});

describe("poll", () => {
	const now = Date.parse(T0) + 10 * 60_000;
	const known = (j: CiJob) => ({
		id: j.id,
		status: j.status,
		runnerName: j.runnerName,
		reason: j.reason,
		finishedAt: j.finishedAt,
	});

	it("reports a job our runner runs under another job's record", () => {
		// The start webhook was missed and the runner's record says it runs
		// job 1, but GitHub says it runs job 2.
		const two = apiJob({
			id: 2,
			status: "in_progress",
			runner_name: "dokploy-1-1",
		});
		expect(
			selectPollActions(
				[two],
				[known(waitingFor("1", { status: "running" })), known(row("2"))],
				now,
			),
		).toEqual([{ job: two, action: "in_progress" }]);
	});

	it("queues a job again that GitHub still has queued after Dokploy closed it", () => {
		const one = apiJob({ id: 1 });
		const closed = (finishedAt: string, reason = TAKEN_REASON) =>
			known(row("1", { status: "skipped", reason, finishedAt }));
		const old = new Date(now - REQUEUE_GRACE_MS).toISOString();
		const fresh = new Date(now - 5_000).toISOString();
		expect(selectPollActions([one], [closed(old)], now)).toEqual([
			{ job: one, action: "requeue" },
		]);
		// A result may still be on its way.
		expect(selectPollActions([one], [closed(fresh)], now)).toEqual([]);
		// Someone stopped it, or a rule skipped it: it stays closed.
		expect(
			selectPollActions([one], [closed(old, "Stopped from the CI page")], now),
		).toEqual([]);
		expect(
			selectPollActions([one], [closed(old, "CI runners are off")], now),
		).toEqual([]);
		// Waiting for a runner already.
		expect(selectPollActions([one], [known(row("1"))], now)).toEqual([]);
	});

	it("requeues only records Dokploy closed by itself", () => {
		const at = new Date(now - 2 * REQUEUE_GRACE_MS).toISOString();
		const closed = (status: CiJob["status"], reason: string) =>
			shouldRequeue({ status, reason, finishedAt: at }, now);
		expect(closed("cancelled", IDLE_REASON)).toBe(true);
		expect(closed("error", RUNNER_GONE_REASON)).toBe(true);
		expect(closed("error", "The GitHub connection for this job is gone")).toBe(
			false,
		);
		expect(closed("waiting", TAKEN_REASON)).toBe(false);
		expect(
			shouldRequeue(
				{ status: "skipped", reason: TAKEN_REASON, finishedAt: null },
				now,
			),
		).toBe(false);
	});
});
