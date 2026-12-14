import {
	bigint,
	boolean,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { organization } from "./account";

export type CiRunnerKind = "dokploy" | "github" | "self-hosted";

export type CiJobStep = {
	number: number;
	name: string;
	status: string;
	conclusion: string | null;
	startedAt: string | null;
	completedAt: string | null;
};

export type CiFailureCategory =
	| "oom"
	| "disk"
	| "timeout"
	| "network"
	| "auth"
	| "missing-secret"
	| "dependencies"
	| "docker-build"
	| "types-lint"
	| "tests"
	| "runner-lost"
	| "service"
	| "database"
	| "cancelled"
	| "unknown";

/** One recognised reason a job failed, with what to do about it. */
export type CiCause = {
	id: string;
	title: string;
	detail: string | null;
	fix: string;
	evidence: string[];
};

/** A file and line a type checker or linter complained about. */
export type CiProblem = {
	file: string;
	line: number | null;
	message: string;
};

export type CiFailure = {
	category: CiFailureCategory;
	title: string;
	hint: string;
	evidence: string[];
	failedStep: string | null;
	tests: string[];
	annotations: string[];
	tail: string[];
	/** Cards written before the step-aware summary lack the fields below. */
	version?: number;
	exitCode?: number | null;
	/** The failed step's command, from its `Run` line. */
	command?: string | null;
	/** Line number, in the stored log, of the first error in the failed step. */
	errorLine?: number | null;
	/** About 20 lines around that error, without colours. */
	context?: { n: number; text: string }[];
	causes?: CiCause[];
	testCounts?: { passed: number | null; failed: number } | null;
	problems?: CiProblem[];
	fix?: string | null;
};

export type CiExplanation = {
	summary: string;
	cause: string;
	fix: string[];
	model: string;
	at: string;
};

export type CiLogState = "none" | "pending" | "stored" | "failed" | "expired";

/**
 * Every workflow job GitHub reports for a connected repository, whichever
 * runner it used. The runner queue in `ci.jobs` stays separate: it only
 * tracks jobs that asked for a Dokploy runner.
 */
export const abhashCiJob = pgTable(
	"abhash_ci_job",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		githubId: text("github_id"),
		repo: text("repo").notNull(),
		repoKey: text("repo_key").notNull(),
		defaultBranch: text("default_branch"),
		workflowName: text("workflow_name"),
		jobName: text("job_name"),
		runId: bigint("run_id", { mode: "number" }).notNull(),
		runAttempt: integer("run_attempt").notNull().default(1),
		jobId: bigint("job_id", { mode: "number" }).notNull(),
		headSha: text("head_sha"),
		branch: text("branch"),
		event: text("event"),
		prNumber: integer("pr_number"),
		actor: text("actor"),
		htmlUrl: text("html_url"),
		labels: jsonb("labels").$type<string[]>().notNull().default([]),
		runnerKind: text("runner_kind").$type<CiRunnerKind>(),
		runnerName: text("runner_name"),
		serverId: text("server_id"),
		serverName: text("server_name"),
		status: text("status").notNull().default("queued"),
		conclusion: text("conclusion"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		startedAt: timestamp("started_at"),
		completedAt: timestamp("completed_at"),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
		queueSeconds: integer("queue_seconds"),
		durationSeconds: integer("duration_seconds"),
		steps: jsonb("steps").$type<CiJobStep[]>().notNull().default([]),
		failure: jsonb("failure").$type<CiFailure>(),
		logState: text("log_state").$type<CiLogState>().notNull().default("none"),
		logPath: text("log_path"),
		logSize: integer("log_size"),
		logError: text("log_error"),
		flaky: boolean("flaky").notNull().default(false),
		explanation: jsonb("explanation").$type<CiExplanation>(),
	},
	(t) => [
		uniqueIndex("abhash_ci_job_job_id_idx").on(t.jobId),
		index("abhash_ci_job_org_created_idx").on(t.organizationId, t.createdAt),
		index("abhash_ci_job_repo_idx").on(
			t.organizationId,
			t.repoKey,
			t.branch,
			t.completedAt,
		),
		index("abhash_ci_job_sha_idx").on(t.repoKey, t.headSha),
	],
);

export type CiJobRow = typeof abhashCiJob.$inferSelect;
