import {
	boolean,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { organization } from "./account";
import { applications } from "./application";
import { server } from "./server";

/** Servers that new databases may land on. */
export const abhashDatabasePool = pgTable(
	"abhash_database_pool",
	{
		serverId: text("server_id")
			.primaryKey()
			.references(() => server.serverId, { onDelete: "cascade" }),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		addedAt: timestamp("added_at").defaultNow().notNull(),
	},
	(t) => [index("abhash_database_pool_org_idx").on(t.organizationId)],
);

export type AutoscaleDecision = {
	at: string;
	action: "up" | "down" | "hold";
	from: number;
	to: number;
	reason: string;
	cpu?: number | null;
	memory?: number | null;
};

export const abhashAutoscale = pgTable("abhash_autoscale", {
	applicationId: text("application_id")
		.primaryKey()
		.references(() => applications.applicationId, { onDelete: "cascade" }),
	organizationId: text("organization_id")
		.notNull()
		.references(() => organization.id, { onDelete: "cascade" }),
	enabled: boolean("enabled").notNull().default(false),
	minReplicas: integer("min_replicas").notNull().default(1),
	maxReplicas: integer("max_replicas").notNull().default(3),
	/** Average CPU per replica, in percent of one core as `docker stats` shows it. */
	cpuTarget: integer("cpu_target"),
	/** Average memory per replica, in percent of its limit. */
	memoryTarget: integer("memory_target"),
	cooldownSeconds: integer("cooldown_seconds").notNull().default(300),
	lastScaledAt: timestamp("last_scaled_at"),
	decisions: jsonb("decisions")
		.$type<AutoscaleDecision[]>()
		.notNull()
		.default([]),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export type DatabaseReplicaEngine = "postgres" | "redis";
export type DatabaseReplicaStatus =
	| "creating"
	| "streaming"
	| "failed"
	| "promoted";

export const abhashDatabaseReplica = pgTable(
	"abhash_database_replica",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		engine: text("engine").$type<DatabaseReplicaEngine>().notNull(),
		primaryId: text("primary_id").notNull(),
		serverId: text("server_id").references(() => server.serverId, {
			onDelete: "set null",
		}),
		appName: text("app_name").notNull(),
		volumeName: text("volume_name").notNull(),
		status: text("status")
			.$type<DatabaseReplicaStatus>()
			.notNull()
			.default("creating"),
		message: text("message"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		promotedAt: timestamp("promoted_at"),
	},
	(t) => [index("abhash_database_replica_primary_idx").on(t.primaryId)],
);

export type DatabaseMoveStep = {
	label: string;
	status: "waiting" | "running" | "done" | "failed" | "skipped";
	ms?: number;
	message?: string;
};

export const abhashDatabaseMove = pgTable(
	"abhash_database_move",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		engine: text("engine").notNull(),
		databaseId: text("database_id").notNull(),
		fromServerId: text("from_server_id"),
		toServerId: text("to_server_id"),
		method: text("method").$type<"dump-freeze" | "stop-copy">().notNull(),
		status: text("status")
			.$type<"running" | "done" | "failed">()
			.notNull()
			.default("running"),
		steps: jsonb("steps").$type<DatabaseMoveStep[]>().notNull().default([]),
		downtimeMs: integer("downtime_ms"),
		error: text("error"),
		startedAt: timestamp("started_at").defaultNow().notNull(),
		finishedAt: timestamp("finished_at"),
	},
	(t) => [index("abhash_database_move_db_idx").on(t.databaseId)],
);
