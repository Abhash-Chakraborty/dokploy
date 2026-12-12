import {
	boolean,
	integer,
	jsonb,
	pgTable,
	real,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import { organization } from "./account";
import { applications } from "./application";
import { deployments } from "./deployment";

export type BlueGreenPhase =
	| "idle"
	| "starting"
	| "checking"
	| "waiting"
	| "canary"
	| "switched"
	| "finishing"
	| "finished"
	| "switched_back"
	| "cancelled"
	| "failed";

export type BlueGreenTarget = "live" | "next";

export type BlueGreenEvent = {
	at: string;
	phase: BlueGreenPhase;
	message: string;
};

export type DeployStrategy = "rolling" | "blue_green" | "canary";

export type CanaryLowTraffic = "continue" | "hold";

export type CanarySide = {
	requests: number;
	errors: number;
	errorRate: number;
	p95Ms: number | null;
};

/** One point of a rollout timeline: the weight on the new copy and, after a step, what decided it. */
export type RolloutPoint = {
	at: string;
	weight: number;
	step: number;
	verdict?: "pass" | "fail" | "low" | "hold";
	reason?: string;
	live?: CanarySide;
	next?: CanarySide;
};

/** Per-app blue-green settings and the state of the current run. */
export const abhashBlueGreen = pgTable("abhash_blue_green", {
	applicationId: text("application_id")
		.primaryKey()
		.references(() => applications.applicationId, { onDelete: "cascade" }),
	organizationId: text("organization_id")
		.notNull()
		.references(() => organization.id, { onDelete: "cascade" }),
	enabled: boolean("enabled").notNull().default(false),
	healthPath: text("health_path").notNull().default("/"),
	healthTimeoutSeconds: integer("health_timeout_seconds")
		.notNull()
		.default(180),
	askBeforeSwitch: boolean("ask_before_switch").notNull().default(false),
	keepMinutes: integer("keep_minutes").notNull().default(10),
	/** `enabled` follows it: true for blue_green and canary, kept for older code paths. */
	strategy: text("strategy")
		.$type<DeployStrategy>()
		.notNull()
		.default("rolling"),
	canarySteps: jsonb("canary_steps")
		.$type<number[]>()
		.notNull()
		.default([5, 25, 50, 100]),
	canaryStepMinutes: integer("canary_step_minutes").notNull().default(3),
	canarySticky: boolean("canary_sticky").notNull().default(false),
	canaryMaxErrorPercent: real("canary_max_error_percent").notNull().default(1),
	canaryErrorRatio: real("canary_error_ratio").notNull().default(2),
	canaryLatencyRatio: real("canary_latency_ratio").notNull().default(1.5),
	canaryMinRequests: integer("canary_min_requests").notNull().default(20),
	canaryLowTraffic: text("canary_low_traffic")
		.$type<CanaryLowTraffic>()
		.notNull()
		.default("continue"),
	releaseCommand: text("release_command"),
	releaseTimeoutSeconds: integer("release_timeout_seconds")
		.notNull()
		.default(600),
	drainSeconds: integer("drain_seconds").notNull().default(30),
	/** Which copy every Traefik service of the app's domains points at. */
	active: text("active").$type<BlueGreenTarget>().notNull().default("live"),
	phase: text("phase").$type<BlueGreenPhase>().notNull().default("idle"),
	message: text("message"),
	deploymentId: text("deployment_id"),
	previewHost: text("preview_host"),
	startedAt: timestamp("started_at"),
	switchedAt: timestamp("switched_at"),
	keepUntil: timestamp("keep_until"),
	finishedAt: timestamp("finished_at"),
	events: jsonb("events").$type<BlueGreenEvent[]>().notNull().default([]),
	canaryStep: integer("canary_step").notNull().default(0),
	canaryWeight: integer("canary_weight").notNull().default(0),
	canaryPaused: boolean("canary_paused").notNull().default(false),
	stepStartedAt: timestamp("step_started_at"),
	points: jsonb("points").$type<RolloutPoint[]>().notNull().default([]),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/** A copy of each run's timeline per deployment, so older deploys keep theirs. */
export const abhashRolloutTimeline = pgTable("abhash_rollout_timeline", {
	deploymentId: text("deployment_id")
		.primaryKey()
		.references(() => deployments.deploymentId, { onDelete: "cascade" }),
	applicationId: text("application_id")
		.notNull()
		.references(() => applications.applicationId, { onDelete: "cascade" }),
	strategy: text("strategy").$type<DeployStrategy>().notNull(),
	phase: text("phase").$type<BlueGreenPhase>().notNull(),
	events: jsonb("events").$type<BlueGreenEvent[]>().notNull().default([]),
	points: jsonb("points").$type<RolloutPoint[]>().notNull().default([]),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
