import {
	bigint,
	index,
	integer,
	jsonb,
	pgTable,
	real,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { organization } from "./account";
import { server } from "./server";

export type DiskBreakdown = Partial<
	Record<
		"volumes" | "images" | "containerLogs" | "journal" | "buildCache",
		number
	>
>;

/** A disk reading every few hours, kept for the upkeep trend and forecast. */
export const abhashDiskSample = pgTable(
	"abhash_disk_sample",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		/** Null for the Dokploy host. */
		serverId: text("server_id").references(() => server.serverId, {
			onDelete: "cascade",
		}),
		usedBytes: bigint("used_bytes", { mode: "number" }).notNull(),
		totalBytes: bigint("total_bytes", { mode: "number" }).notNull(),
		breakdown: jsonb("breakdown").$type<DiskBreakdown>().notNull().default({}),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => [
		index("abhash_disk_sample_target_idx").on(
			t.organizationId,
			t.serverId,
			t.createdAt,
		),
	],
);

/** Memory and CPU of one service at one moment, from `docker stats`. */
export const abhashUsageSample = pgTable(
	"abhash_usage_sample",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		serverId: text("server_id").references(() => server.serverId, {
			onDelete: "cascade",
		}),
		appName: text("app_name").notNull(),
		memoryBytes: bigint("memory_bytes", { mode: "number" }).notNull(),
		cpuPercent: real("cpu_percent").notNull().default(0),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => [index("abhash_usage_sample_app_idx").on(t.appName, t.createdAt)],
);

export type RecoveryCheck = { name: string; ok: boolean; detail: string };

/** A restore of Dokploy's own backup into a throwaway database. */
export const abhashRecoveryDrill = pgTable(
	"abhash_recovery_drill",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		backupId: text("backup_id"),
		/** The backup file that was restored. */
		file: text("file"),
		status: text("status")
			.$type<"running" | "passed" | "failed">()
			.notNull()
			.default("running"),
		trigger: text("trigger")
			.$type<"schedule" | "manual">()
			.notNull()
			.default("manual"),
		checks: jsonb("checks").$type<RecoveryCheck[]>().notNull().default([]),
		durationMs: integer("duration_ms"),
		error: text("error"),
		startedAt: timestamp("started_at").defaultNow().notNull(),
		finishedAt: timestamp("finished_at"),
	},
	(t) => [
		index("abhash_recovery_drill_org_idx").on(t.organizationId, t.startedAt),
	],
);
