import {
	boolean,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import { organization } from "./account";
import { applications } from "./application";

export type BlueGreenPhase =
	| "idle"
	| "starting"
	| "checking"
	| "waiting"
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
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
