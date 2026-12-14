import type { CiJobStep } from "@dokploy/server/db/schema";
import {
	diagnoseFailure,
	failureIsStale,
	failureMarkdown,
	parseLog,
	problemsOf,
	runnerSizeOf,
	splitLogBySteps,
	testCountsOf,
	testNamesOf,
} from "@dokploy/server/services/abhash/ci/diagnose";
import {
	buildRunGraph,
	jobMatchesSpec,
	parseWorkflowJobs,
} from "@dokploy/server/services/abhash/ci/graph";
import { describe, expect, it, vi } from "vitest";

// run.ts reads the database; only its pure helpers are tested here.
vi.mock("@dokploy/server/db", () => ({ db: {} }));
const { runLabel, stuckState } = await import(
	"@dokploy/server/services/abhash/ci/run"
);

const step = (
	number: number,
	name: string,
	conclusion: string | null,
	start: string,
	end: string | null,
): CiJobStep => ({
	number,
	name,
	status: conclusion === null ? "in_progress" : "completed",
	conclusion,
	startedAt: `2026-12-14T09:${start}Z`,
	completedAt: end ? `2026-12-14T09:${end}Z` : null,
});

const at = (time: string, text: string) =>
	`2026-12-14T09:${time}.5000000Z ${text}`;

/**
 * Shaped like Baumatching PR #19: a bun test step that fails, then post
 * steps that all start in the same second as the failure.
 */
const STEPS: CiJobStep[] = [
	step(1, "Set up job", "success", "16:29", "16:30"),
	step(2, "Initialize containers", "success", "16:30", "16:40"),
	step(3, "Run actions/checkout@v4", "success", "16:40", "16:41"),
	step(4, "Install", "success", "16:41", "18:57"),
	step(5, "Test", "failure", "18:57", "19:54"),
	step(18, "Post Run oven-sh/setup-bun@v2", "skipped", "19:54", "19:54"),
	step(19, "Post Run actions/checkout@v4", "success", "19:54", "19:54"),
	step(20, "Stop containers", "success", "19:54", "19:55"),
	step(21, "Complete job", "success", "19:55", "19:55"),
];

const LOG = [
	at("16:29", "Current runner version: '2.339.0'"),
	at("16:29", "Runner name: 'dokploy-151525132963-1'"),
	at("16:30", "##[group]Checking docker version"),
	at("16:31", "##[endgroup]"),
	at("16:31", "##[group]Starting postgres service container"),
	at("16:40", "##[endgroup]"),
	at("16:40", "##[group]Run actions/checkout@v4"),
	at("16:41", "##[endgroup]"),
	at("18:56", "##[group]Run bun install --frozen-lockfile"),
	at("18:56", "bun install --frozen-lockfile"),
	at("18:56", "##[endgroup]"),
	at("18:57", "##[group]Run bun run test"),
	at("18:57", "bun run test"),
	at("18:57", "env:"),
	at("18:57", "  SMTP_PASSWORD: "),
	at("18:57", "  STRIPE_SECRET_KEY: "),
	at("18:57", "##[endgroup]"),
	at("19:20", "web test: ::group::src/lib/server/newsletter.test.ts:"),
	at(
		"19:20",
		"web test: notification failed error: connect ECONNREFUSED 127.0.0.1:1025",
	),
	at("19:20", "web test:       errno: -111,"),
	at("19:21", "web test: (fail) newsletter > double opt-in works [6.37ms]"),
	at("19:21", "web test: ::endgroup::"),
	at("19:22", "web test: ::group::src/lib/auth/errors.test.ts:"),
	at("19:22", "web test: (pass) sign-in errors > too many attempts [0.03ms]"),
	at("19:22", "web test: ::endgroup::"),
	at("19:50", "web test: 1 tests failed:"),
	at("19:50", "web test: (fail) newsletter > double opt-in works [6.37ms]"),
	at("19:50", "web test:  225 pass"),
	at("19:50", "web test:  1 fail"),
	at("19:50", "web test: Ran 226 tests across 45 files. [21.14s]"),
	at("19:50", 'error: script "test" exited with code 1'),
	at("19:54", "##[error]Process completed with exit code 1."),
	at("19:54", "Post job cleanup."),
	at("19:54", "[command]/usr/bin/git version"),
	at("19:54", "Print service container logs: abc_postgis"),
	at("19:54", " 2026-12-14 09:19:39.507 UTC [402] ERROR:  deadlock detected"),
	at("19:55", "Stop and remove container: abc_postgis"),
	at("19:55", "Cleaning up orphan processes"),
].join("\n");

describe("log split by step", () => {
	it("gives each step its own lines, even when steps share a second", () => {
		const lines = parseLog(LOG);
		const sections = splitLogBySteps(lines, STEPS);
		const text = (name: string) => {
			const s = sections.find((x) => x.name === name);
			return s && s.start >= 0
				? lines.slice(s.start, s.end + 1).map((l) => l.text)
				: [];
		};
		expect(text("Set up job")[0]).toContain("Current runner version");
		expect(text("Initialize containers")[0]).toBe(
			"##[group]Checking docker version",
		);
		expect(text("Install")[0]).toContain("Run bun install");
		expect(text("Test")[0]).toBe("##[group]Run bun run test");
		expect(text("Test").at(-1)).toBe(
			"##[error]Process completed with exit code 1.",
		);
		expect(text("Post Run oven-sh/setup-bun@v2")).toEqual([]);
		expect(text("Post Run actions/checkout@v4")).toEqual([
			"Post job cleanup.",
			"[command]/usr/bin/git version",
		]);
		expect(text("Stop containers")[0]).toContain(
			"Print service container logs",
		);
		expect(text("Stop containers")).toContain(
			" 2026-12-14 09:19:39.507 UTC [402] ERROR:  deadlock detected",
		);
		expect(text("Complete job")).toEqual(["Cleaning up orphan processes"]);
	});

	it("splits a log without timestamps by its step markers", () => {
		const bare = parseLog(
			LOG.split("\n")
				.map((l) => l.replace(/^\S+Z /, ""))
				.join("\n"),
		);
		const sections = splitLogBySteps(bare, STEPS);
		const test = sections.find((s) => s.name === "Test");
		expect(bare[test?.start ?? 0]?.text).toBe("##[group]Run bun run test");
		const post = sections.find(
			(s) => s.name === "Post Run actions/checkout@v4",
		);
		expect(bare[post?.start ?? 0]?.text).toBe("Post job cleanup.");
	});

	it("keeps a composite action's own Run groups in its step", () => {
		const steps = [
			step(1, "Set up job", "success", "00:00", "00:01"),
			step(2, "Run ./.github/actions/setup", "success", "00:01", "00:30"),
			step(3, "Build", "success", "00:30", "00:40"),
		];
		const lines = parseLog(
			[
				at("00:00", "Current runner version: '2.339.0'"),
				at("00:01", "##[group]Run ./.github/actions/setup"),
				at("00:05", "##[group]Run npm ci"),
				at("00:29", "added 900 packages"),
				at("00:30", "##[group]Run npm run build"),
			].join("\n"),
		);
		const sections = splitLogBySteps(lines, steps);
		expect(sections[1]).toMatchObject({ start: 1, end: 3 });
		expect(sections[2]).toMatchObject({ start: 4, end: 4 });
	});
});

describe("failure summary", () => {
	it("explains the Baumatching test failure: service on localhost, 1 of 226 tests", () => {
		const card = diagnoseFailure({
			conclusion: "failure",
			steps: STEPS,
			log: LOG,
			runnerKind: "dokploy",
		});
		expect(card.failedStep).toBe("Test");
		expect(card.exitCode).toBe(1);
		expect(card.command).toBe("bun run test");
		expect(card.category).toBe("service");
		expect(card.causes?.map((c) => c.id)).toEqual([
			"service-unreachable",
			"tests",
		]);
		expect(card.causes?.[0]?.detail).toBe(
			"Nothing answered on 127.0.0.1:1025 (SMTP).",
		);
		expect(card.fix).toContain("DOCKER_HOST");
		expect(card.fix).toContain("SMTP_HOST=docker");
		expect(card.causes?.[1]?.detail).toBe("225 pass, 1 fail");
		expect(card.testCounts).toEqual({ passed: 225, failed: 1 });
		expect(card.tests).toEqual([
			"src/lib/server/newsletter.test.ts > newsletter > double opt-in works",
		]);
		// The env block's empty secrets aren't blamed when tests explain it.
		expect(card.causes?.some((c) => c.id === "empty-secret")).toBe(false);
		// The first error is the refused connection, with its context.
		const first = card.context?.find((l) => l.n === card.errorLine);
		expect(first?.text).toBe(
			"notification failed error: connect ECONNREFUSED 127.0.0.1:1025",
		);
		expect(card.context?.length).toBeLessThanOrEqual(20);
		// The service log's deadlock, printed by "Stop containers", stays out.
		expect(card.tail.join("\n")).not.toContain("deadlock");
		expect(failureIsStale(card)).toBe(false);
		expect(failureIsStale({ ...card, version: undefined })).toBe(true);
	});

	it("names Prisma P1001 against localhost and the sidecar fix", () => {
		const card = diagnoseFailure({
			conclusion: "failure",
			runnerKind: "dokploy",
			steps: [
				step(1, "Set up job", "success", "00:00", "00:01"),
				step(2, "Database", "failure", "00:01", "00:09"),
			],
			log: [
				at("00:00", "Current runner version: '2.339.0'"),
				at("00:01", "##[group]Run set -euo pipefail"),
				at("00:01", "##[endgroup]"),
				at(
					"00:08",
					"Error: P1001: Can't reach database server at `localhost:5432`",
				),
				at("00:08", "##[error]Process completed with exit code 1."),
			].join("\n"),
		});
		expect(card.category).toBe("database");
		expect(card.title).toBe("Database not reachable");
		expect(card.fix).toContain("docker:5432");
		expect(card.errorLine).toBe(4);
	});

	it("names the runner size when a docker build runs out of memory", () => {
		const card = diagnoseFailure({
			conclusion: "failure",
			runnerKind: "dokploy",
			runner: runnerSizeOf(["self-hosted", "dokploy"], 4),
			steps: [step(1, "Build image", "failure", "00:00", "05:00")],
			log: [
				at("00:00", "##[group]Run docker buildx build ."),
				at("00:00", "##[endgroup]"),
				at(
					"04:50",
					'#14 61.2 error: script "build" was terminated by signal SIGKILL',
				),
				at(
					"04:50",
					"ERROR: failed to build: ResourceExhausted: process killed",
				),
				at("05:00", "##[error]Process completed with exit code 1."),
			].join("\n"),
		});
		expect(card.category).toBe("oom");
		expect(card.causes?.[0]?.detail).toBe("Out of memory on the 4 GB runner.");
		expect(card.fix).toContain("dokploy-4cpu (8 GB)");
		expect(card.fix).toContain("dokploy-8cpu (16 GB)");
		expect(runnerSizeOf(["Dokploy-8cpu"], 4)).toEqual({
			memoryGb: 16,
			label: "dokploy-8cpu",
		});
	});

	it("says a run was cancelled for a newer one", () => {
		const card = diagnoseFailure({
			conclusion: "cancelled",
			steps: [step(1, "Test", "cancelled", "00:00", "00:10")],
			log: at(
				"00:10",
				"##[error]Canceling since a higher priority waiting request for 'ci-refs/heads/main' exists",
			),
		});
		expect(card.category).toBe("cancelled");
		expect(card.title).toBe("Cancelled for a newer run");
	});

	it("lists type and lint errors with file and line", () => {
		const { types, lint } = problemsOf([
			"src/app.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
			"/home/runner/_work/web/web/src/x.tsx:3:1 - error TS2304: Cannot find name 'y'.",
			"src/util.ts:8:3 lint/style/useConst  FIXABLE  ━━━━",
			"/home/runner/_work/web/web/src/a.js",
			"  4:10  error  'z' is defined but never used  no-unused-vars",
		]);
		expect(types).toEqual([
			{
				file: "src/app.ts",
				line: 12,
				message: "TS2322: Type 'string' is not assignable to type 'number'.",
			},
			{ file: "src/x.tsx", line: 3, message: "TS2304: Cannot find name 'y'." },
		]);
		expect(lint).toEqual([
			{ file: "src/util.ts", line: 8, message: "lint/style/useConst" },
			{
				file: "src/a.js",
				line: 4,
				message: "'z' is defined but never used (no-unused-vars)",
			},
		]);
	});

	it("counts tests from bun, vitest, jest and pytest", () => {
		expect(testCountsOf([" 225 pass", " 1 fail"])).toEqual({
			passed: 225,
			failed: 1,
		});
		expect(testCountsOf(["      Tests  2 failed | 40 passed (42)"])).toEqual({
			passed: 40,
			failed: 2,
		});
		expect(
			testCountsOf(["Tests:       1 failed, 12 passed, 13 total"]),
		).toEqual({ passed: 12, failed: 1 });
		expect(
			testCountsOf(["========= 1 failed, 33 passed in 4.12s ========="]),
		).toEqual({ passed: 33, failed: 1 });
		expect(testCountsOf(["all good"])).toBeNull();
		expect(testNamesOf(["(fail) a > b [1ms]", "(fail) a > b [1ms]"])).toEqual([
			"a > b",
		]);
	});

	it("writes Markdown an agent or a pull request can take as is", () => {
		const card = diagnoseFailure({
			conclusion: "failure",
			steps: STEPS,
			log: LOG,
			runnerKind: "dokploy",
		});
		const md = failureMarkdown(
			{
				repo: "acme/web",
				workflowName: "Checks",
				jobName: "checks",
				branch: "ci/pipeline",
				headSha: "531eda4ffbe84bce",
				prNumber: 19,
				event: "pull_request",
				htmlUrl: null,
				conclusion: "failure",
			},
			card,
			"https://dokploy.example/dashboard/ci/jobs/x",
		);
		expect(md).toContain("### CI failed: acme/web · Checks / checks");
		expect(md).toContain("step **Test** · exit code 1");
		expect(md).toContain("**Cause:** Service container not reachable");
		expect(md).toContain("**Also:** Tests failed. 225 pass, 1 fail");
		expect(md).toContain("**Suggested fix:**");
		expect(md).toContain("```text");
		expect(md).toContain("ECONNREFUSED 127.0.0.1:1025");
	});
});

describe("job graph", () => {
	const WORKFLOW = `
name: Release
on: push
jobs:
  checks:
    uses: ./.github/workflows/checks.yml
  build:
    needs: checks
    runs-on: [self-hosted, dokploy]
    steps: [{ run: make }]
  deploy:
    name: Deploy to \${{ inputs.env }}
    needs: [build]
    runs-on: ubuntu-latest
    steps: [{ run: make deploy }]
`;
	it("reads jobs and needs from the workflow", () => {
		expect(parseWorkflowJobs(WORKFLOW)).toEqual([
			{ key: "checks", name: null, needs: [] },
			{ key: "build", name: null, needs: ["checks"] },
			{ key: "deploy", name: "Deploy to ${{ inputs.env }}", needs: ["build"] },
		]);
		expect(parseWorkflowJobs("not: [valid")).toEqual([]);
	});

	it("matches GitHub's job names to the workflow's jobs", () => {
		const [checks, build, deploy] = parseWorkflowJobs(WORKFLOW);
		expect(jobMatchesSpec("checks / checks", checks!)).toBe(true);
		expect(jobMatchesSpec("build (20, ubuntu)", build!)).toBe(true);
		expect(jobMatchesSpec("builder", build!)).toBe(false);
		expect(jobMatchesSpec("Deploy to production", deploy!)).toBe(true);
	});

	it("lays out checks → build → deploy from needs", () => {
		const t = (m: number) => new Date(Date.UTC(2026, 11, 14, 9, m));
		const jobs = [
			{
				id: "a",
				name: "checks / checks",
				createdAt: t(0),
				startedAt: t(0),
				completedAt: t(5),
			},
			{
				id: "b",
				name: "build",
				createdAt: t(5),
				startedAt: t(6),
				completedAt: null,
			},
			{
				id: "c",
				name: "Deploy to prod",
				createdAt: t(5),
				startedAt: null,
				completedAt: null,
			},
		];
		const graph = buildRunGraph(jobs, parseWorkflowJobs(WORKFLOW));
		expect(graph.source).toBe("needs");
		expect(graph.columns).toEqual([["a"], ["b"], ["c"]]);
		expect(graph.edges).toEqual([
			{ from: "a", to: "b" },
			{ from: "b", to: "c" },
		]);
		// Without the file, timing still puts build after checks.
		const timing = buildRunGraph(jobs.slice(0, 2), null);
		expect(timing.source).toBe("timing");
		expect(timing.columns).toEqual([["a"], ["b"]]);
	});

	it("keeps parallel jobs in one column", () => {
		const t = new Date("2026-12-14T09:00:00Z");
		const graph = buildRunGraph(
			[
				{
					id: "a",
					name: "lint",
					createdAt: t,
					startedAt: t,
					completedAt: null,
				},
				{
					id: "b",
					name: "test",
					createdAt: t,
					startedAt: t,
					completedAt: null,
				},
			],
			null,
		);
		expect(graph.columns).toEqual([["a", "b"]]);
	});
});

describe("run names and stuck jobs", () => {
	it("names a run after its repository", () => {
		expect(runLabel("SAITS/baumatching", 42)).toBe("baumatching#42");
	});

	it("flags a job queued too long, with the queue's reason", () => {
		const now = Date.parse("2026-12-14T10:00:00Z");
		const job = {
			status: "queued",
			createdAt: new Date("2026-12-14T09:45:00Z"),
		};
		expect(stuckState(job, null, now)?.reason).toContain(
			"No runner picked it up",
		);
		expect(
			stuckState(
				job,
				{
					status: "queued",
					reason: "No CI server has 16 GB free",
					queuedAt: "2026-12-14T09:45:00Z",
					launchedAt: null,
				},
				now,
			)?.reason,
		).toBe("No CI server has 16 GB free");
		expect(
			stuckState(
				{ ...job, createdAt: new Date("2026-12-14T09:58:00Z") },
				null,
				now,
			),
		).toBeNull();
		expect(stuckState({ ...job, status: "in_progress" }, null, now)).toBeNull();
		expect(
			stuckState(
				job,
				{
					status: "starting",
					reason: null,
					queuedAt: "2026-12-14T09:45:00Z",
					launchedAt: "2026-12-14T09:50:00Z",
				},
				now,
			)?.reason,
		).toBe("The runner was started but never connected");
	});
});
