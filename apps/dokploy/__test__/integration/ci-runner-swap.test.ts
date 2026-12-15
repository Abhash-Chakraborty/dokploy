import {
	attributeRunner,
	type CiJob,
	findCiJob,
	insertCiJob,
	listCiJobs,
	patchCiJobByRunner,
} from "@dokploy/server/services/abhash/ci/jobs";
import { getSetting, setSetting } from "@dokploy/server/services/abhash/flags";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const KEY = "ci.jobs";
let saved: unknown = [];

const row = (id: string, patch: Partial<CiJob> = {}): CiJob => ({
	id,
	organizationId: "org-swap-test",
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
	queuedAt: new Date().toISOString(),
	launchedAt: null,
	startedAt: null,
	finishedAt: null,
	...patch,
});

const waiting = (id: string, patch: Partial<CiJob> = {}) =>
	row(id, {
		status: "waiting",
		target: "server-1",
		runnerName: `dokploy-${id}-1`,
		attempts: 1,
		launchedAt: new Date().toISOString(),
		...patch,
	});

beforeAll(async () => {
	saved = await getSetting(KEY, []);
	await setSetting(KEY, []);
});

afterAll(async () => {
	await setSetting(KEY, saved);
});

describe("runner swap against the settings store", () => {
	it("keeps every job covered when the webhook and the poller report the same start", async () => {
		await setSetting(KEY, []);
		await insertCiJob(waiting("101"));
		await insertCiJob(waiting("102"));
		await insertCiJob(row("103"));
		// The runner for 101 took 103; webhook and poller both say so, and
		// the runner for 102 took 101 at the same moment.
		await Promise.all([
			attributeRunner({
				runnerName: "dokploy-101-1",
				jobId: "103",
				fresh: row("103"),
			}),
			attributeRunner({
				runnerName: "dokploy-101-1",
				jobId: "103",
				fresh: row("103"),
			}),
			attributeRunner({
				runnerName: "dokploy-102-1",
				jobId: "101",
				fresh: row("101"),
			}),
		]);
		const jobs = await listCiJobs("org-swap-test");
		expect(jobs).toHaveLength(3);
		expect((await findCiJob("103"))?.runnerName).toBe("dokploy-101-1");
		expect((await findCiJob("103"))?.slot).toBe("101");
		expect((await findCiJob("101"))?.runnerName).toBe("dokploy-102-1");
		expect((await findCiJob("101"))?.slot).toBe("102");
		expect((await findCiJob("102"))?.status).toBe("queued");
		// No runner is on two records, and no record lost its job.
		const runners = jobs.map((j) => j.runnerName).filter(Boolean);
		expect(new Set(runners).size).toBe(runners.length);
	});

	it("lands a finished launch on the record that holds the runner", async () => {
		await setSetting(KEY, []);
		await insertCiJob(waiting("201", { status: "starting" }));
		await attributeRunner({
			runnerName: "dokploy-201-1",
			jobId: "202",
			fresh: row("202"),
		});
		await patchCiJobByRunner("dokploy-201-1", (j) =>
			j.status === "starting" ? { status: "waiting" } : null,
		);
		expect((await findCiJob("202"))?.status).toBe("waiting");
		expect((await findCiJob("201"))?.status).toBe("queued");
	});
});
