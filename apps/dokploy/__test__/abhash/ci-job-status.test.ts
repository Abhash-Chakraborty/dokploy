import {
	jobStatusContext,
	jobStatusReport,
} from "@dokploy/server/services/abhash/ci/job-status";
import type { CiJob } from "@dokploy/server/services/abhash/ci/jobs";
import { describe, expect, it } from "vitest";

const job = (over: Partial<CiJob> = {}): CiJob => ({
	id: "1",
	organizationId: "org",
	githubId: "gh",
	repo: "acme/web",
	runId: 7,
	sha: "abc123",
	workflow: "CI",
	name: "check",
	branch: "main",
	url: "https://github.com/acme/web/actions/runs/7/job/1",
	status: "queued",
	reason: null,
	target: null,
	targetName: null,
	runnerName: null,
	cacheVolume: null,
	attempts: 0,
	queuedAt: "2026-12-17T10:00:00.000Z",
	launchedAt: null,
	startedAt: null,
	finishedAt: null,
	...over,
});

describe("jobStatusReport", () => {
	it("posts pending when a job is queued", () => {
		expect(jobStatusReport(undefined, job())).toEqual({
			context: "SAITS Deploy · CI / check",
			state: "pending",
			description: "Waiting for a Dokploy runner",
		});
	});

	it("names the server while the job runs", () => {
		const report = jobStatusReport(
			job(),
			job({ status: "running", targetName: "saits-build" }),
		);
		expect(report?.state).toBe("pending");
		expect(report?.description).toBe("Running on saits-build");
	});

	it("reports success with the run time", () => {
		const report = jobStatusReport(
			job({ status: "running" }),
			job({
				status: "succeeded",
				startedAt: "2026-12-17T10:00:00.000Z",
				finishedAt: "2026-12-17T10:00:41.000Z",
			}),
		);
		expect(report).toMatchObject({
			state: "success",
			description: "Passed in 41 s",
		});
	});

	it("maps failures, timeouts and cancellations", () => {
		const running = job({ status: "running" });
		expect(jobStatusReport(running, job({ status: "failed" }))?.state).toBe(
			"failure",
		);
		expect(jobStatusReport(running, job({ status: "timed_out" }))?.state).toBe(
			"failure",
		);
		expect(jobStatusReport(running, job({ status: "cancelled" }))?.state).toBe(
			"error",
		);
	});

	it("posts nothing when the status didn't change", () => {
		expect(jobStatusReport(job(), job())).toBeNull();
	});

	it("posts nothing for steps between queued and running, or skipped jobs", () => {
		expect(jobStatusReport(job(), job({ status: "starting" }))).toBeNull();
		expect(jobStatusReport(job(), job({ status: "waiting" }))).toBeNull();
		expect(jobStatusReport(undefined, job({ status: "skipped" }))).toBeNull();
	});

	it("clears the pending status when a queued job is skipped", () => {
		expect(
			jobStatusReport(job({ status: "queued" }), job({ status: "skipped" })),
		).toMatchObject({ state: "success", description: "Skipped" });
		expect(
			jobStatusReport(job({ status: "waiting" }), job({ status: "skipped" })),
		).toBeNull();
	});

	it("posts nothing for older records without a commit", () => {
		expect(jobStatusReport(undefined, job({ sha: undefined }))).toBeNull();
	});
});

describe("jobStatusContext", () => {
	it("falls back to the job name or a plain label", () => {
		expect(jobStatusContext({ workflow: null, name: "build" })).toBe(
			"SAITS Deploy · build",
		);
		expect(jobStatusContext({ workflow: null, name: null })).toBe(
			"SAITS Deploy · job",
		);
	});
});
