import {
	type CiJobStatus,
	decideWorkflowJob,
} from "@dokploy/server/services/abhash/ci/decide";
import { RUNNER_GONE_REASON } from "@dokploy/server/services/abhash/ci/placement";
import {
	type ApiJob,
	type ApiRun,
	jobPayload,
	pauseUntil,
	pollBackoff,
	runHeadRepository,
	runsToCheck,
	selectPollActions,
} from "@dokploy/server/services/abhash/ci/poll";
import { describe, expect, it } from "vitest";

const DOKPLOY = ["self-hosted", "dokploy"];

const job = (patch: Partial<ApiJob> = {}): ApiJob => ({
	id: 1,
	run_id: 10,
	status: "queued",
	labels: DOKPLOY,
	runner_name: null,
	name: "checks",
	workflow_name: "Checks",
	...patch,
});

const known = (
	id: string,
	status: CiJobStatus,
	runnerName: string | null = null,
) => ({ id, status, runnerName });

describe("poll job selection", () => {
	it("queues a queued job Dokploy hasn't seen", () => {
		expect(selectPollActions([job()], [])).toEqual([
			{ job: job(), action: "queued" },
		]);
	});

	it("leaves a job the webhook already queued alone", () => {
		expect(selectPollActions([job()], [known("1", "queued")])).toEqual([]);
		expect(selectPollActions([job()], [known("1", "skipped")])).toEqual([]);
	});

	it("queues a job listed twice only once", () => {
		const twice = selectPollActions([job(), job()], []);
		expect(twice).toHaveLength(1);
	});

	it("ignores jobs that don't ask for a Dokploy runner", () => {
		expect(selectPollActions([job({ labels: ["ubuntu-latest"] })], [])).toEqual(
			[],
		);
		expect(selectPollActions([job({ labels: ["self-hosted"] })], [])).toEqual(
			[],
		);
	});

	it("never starts a runner for a job GitHub already assigned or finished", () => {
		const inProgress = job({ status: "in_progress", runner_name: "other" });
		const done = job({ status: "completed", conclusion: "success" });
		const waiting = job({ status: "waiting" });
		expect(selectPollActions([inProgress, done, waiting], [])).toEqual([]);
	});

	it("reports the start of a job one of Dokploy's runners took", () => {
		const started = job({ status: "in_progress", runner_name: "dokploy-5-1" });
		expect(
			selectPollActions([started], [known("5", "waiting", "dokploy-5-1")]),
		).toEqual([{ job: started, action: "in_progress" }]);
		// Already running on its own record: nothing new to say.
		expect(
			selectPollActions(
				[{ ...started, id: 5 }],
				[known("5", "running", "dokploy-5-1")],
			),
		).toEqual([]);
	});

	it("marks a queued job taken when another runner picked it up", () => {
		const taken = job({ status: "in_progress", runner_name: "hosted-1" });
		expect(selectPollActions([taken], [known("1", "queued")])).toEqual([
			{ job: taken, action: "taken" },
		]);
	});

	it("reports the start when Dokploy's own runner took a job it wasn't started for", () => {
		// JIT runners take any matching job: the runner for job 5 took job 1.
		// The start moves the runner to job 1's record and job 5 queues again;
		// marking job 1 taken would leave job 5 without a runner.
		const taken = job({ status: "in_progress", runner_name: "dokploy-5-1" });
		expect(
			selectPollActions(
				[taken],
				[known("1", "queued"), known("5", "running", "dokploy-5-1")],
			),
		).toEqual([{ job: taken, action: "in_progress" }]);
	});

	it("reports completion for active runners and waiting queue entries only", () => {
		const done = job({
			status: "completed",
			conclusion: "failure",
			runner_name: "dokploy-1-1",
		});
		expect(
			selectPollActions([done], [known("1", "running", "dokploy-1-1")]),
		).toEqual([{ job: done, action: "completed" }]);
		expect(
			selectPollActions([done], [known("1", "failed", "dokploy-1-1")]),
		).toEqual([]);
		const elsewhere = job({ status: "completed", runner_name: "hosted" });
		expect(selectPollActions([elsewhere], [known("1", "queued")])).toEqual([
			{ job: elsewhere, action: "completed" },
		]);
	});
});

it("reports completion after the sweep found the runner gone first", () => {
	const done = job({
		status: "completed",
		conclusion: "failure",
		runner_name: "dokploy-1-1",
	});
	const gone = {
		...known("1", "error", "dokploy-1-1"),
		reason: RUNNER_GONE_REASON,
	};
	expect(selectPollActions([done], [gone])).toEqual([
		{ job: done, action: "completed" },
	]);
	// A launch error is final.
	expect(
		selectPollActions(
			[done],
			[{ ...gone, reason: "Couldn't reach the server" }],
		),
	).toEqual([]);
});

describe("poll payload", () => {
	const run: ApiRun = {
		id: 10,
		head_branch: "feature",
		head_sha: "abc",
		head_repository: { full_name: "someone/web" },
		repository: { full_name: "acme/web" },
		triggering_actor: { login: "dev" },
	};

	it("builds the event the webhook would have sent", () => {
		const payload = jobPayload("queued", job(), run, {
			fullName: "acme/web",
			defaultBranch: "main",
		});
		expect(payload.workflow_job?.id).toBe(1);
		expect(payload.workflow_job?.head_branch).toBe("feature");
		expect(payload.repository).toMatchObject({
			full_name: "acme/web",
			default_branch: "main",
		});
		expect(payload.sender?.login).toBe("dev");
	});

	it("goes through the same fork rules as the webhook", () => {
		const payload = jobPayload("queued", job(), run, {
			fullName: "acme/web",
			defaultBranch: "main",
		});
		const head = runHeadRepository(run);
		const fromFork = head ? head !== "acme/web" : null;
		expect(
			decideWorkflowJob({
				payload,
				settings: { enabled: true },
				repo: { allowForks: false },
				fromFork,
			}).kind,
		).toBe("skip");
		// No head repository: unknown origin counts as a fork.
		expect(runHeadRepository({ id: 10 })).toBeNull();
	});
});

describe("poll pacing", () => {
	it("checks listed and tracked runs once, newest first", () => {
		expect(runsToCheck([3, 1], [1, 2])).toEqual([3, 2, 1]);
		expect(runsToCheck([5, 4, 3], [], 2)).toEqual([5, 4]);
	});

	it("backs off on errors up to ten minutes", () => {
		expect(pollBackoff(1)).toBe(30_000);
		expect(pollBackoff(2)).toBe(60_000);
		expect(pollBackoff(20)).toBe(600_000);
	});

	it("follows GitHub's rate limit headers", () => {
		const now = 1_000_000;
		expect(pauseUntil({ "retry-after": "60" }, now)).toBe(now + 60_000);
		expect(
			pauseUntil(
				{ "x-ratelimit-remaining": "3", "x-ratelimit-reset": "2000" },
				now,
			),
		).toBe(2_000_000);
		expect(
			pauseUntil(
				{ "x-ratelimit-remaining": "4000", "x-ratelimit-reset": "2000" },
				now,
			),
		).toBeNull();
		expect(pauseUntil({ "x-poll-interval": "60" }, now)).toBe(now + 60_000);
		expect(pauseUntil({}, now)).toBeNull();
	});
});
