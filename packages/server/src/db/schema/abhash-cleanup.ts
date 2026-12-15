import {
	bigint,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { organization } from "./account";
import { server } from "./server";

export type CleanupRunFreed = Partial<
	Record<
		| "buildCache"
		| "images"
		| "containers"
		| "ciContainers"
		| "ciCaches"
		| "logs"
		| "platformImages"
		| "containerLogs"
		| "journal"
		| "packages"
		| "volumes",
		number
	>
>;

/** One row per cleanup on a server: what started it and what it gave back. */
export const abhashCleanupRun = pgTable(
	"abhash_cleanup_run",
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
		trigger: text("trigger")
			.$type<"schedule" | "pressure" | "manual">()
			.notNull(),
		status: text("status").$type<"done" | "failed">().notNull().default("done"),
		diskBefore: integer("disk_before"),
		diskAfter: integer("disk_after"),
		threshold: integer("threshold"),
		freed: jsonb("freed").$type<CleanupRunFreed>().notNull().default({}),
		freedBytes: bigint("freed_bytes", { mode: "number" }).notNull().default(0),
		message: text("message"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => [
		index("abhash_cleanup_run_target_idx").on(
			t.organizationId,
			t.serverId,
			t.createdAt,
		),
	],
);
