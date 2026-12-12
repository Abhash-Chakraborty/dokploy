import {
	boolean,
	index,
	jsonb,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { organization } from "./account";
import { environments } from "./environment";

export type FreezeWindow =
	| {
			id: string;
			kind: "weekly";
			/** 0 is Sunday, as in `Date.getDay()`. */
			startDay: number;
			/** "HH:MM", 24-hour, in `timeZone`. */
			startTime: string;
			endDay: number;
			endTime: string;
			timeZone: string;
			reason: string;
	  }
	| {
			id: string;
			kind: "once";
			/** ISO timestamps. */
			startsAt: string;
			endsAt: string;
			reason: string;
	  };

/** Freeze windows and the approval rule for one environment. */
export const abhashDeployGuard = pgTable("abhash_deploy_guard", {
	environmentId: text("environment_id")
		.primaryKey()
		.references(() => environments.environmentId, { onDelete: "cascade" }),
	organizationId: text("organization_id")
		.notNull()
		.references(() => organization.id, { onDelete: "cascade" }),
	freezeWindows: jsonb("freeze_windows")
		.$type<FreezeWindow[]>()
		.notNull()
		.default([]),
	requireApproval: boolean("require_approval").notNull().default(false),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/** Pushes and webhook deploys that arrived during a freeze. */
export const abhashHeldDeploy = pgTable(
	"abhash_held_deploy",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		environmentId: text("environment_id")
			.notNull()
			.references(() => environments.environmentId, { onDelete: "cascade" }),
		serviceType: text("service_type")
			.$type<"application" | "compose">()
			.notNull(),
		serviceId: text("service_id").notNull(),
		serviceName: text("service_name").notNull(),
		job: jsonb("job").$type<Record<string, unknown>>().notNull(),
		reason: text("reason").notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => [index("abhash_held_deploy_env_idx").on(t.environmentId)],
);

/** Per-service queue settings. */
export const abhashServiceDeploySetting = pgTable(
	"abhash_service_deploy_setting",
	{
		serviceId: text("service_id").primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		serviceType: text("service_type")
			.$type<"application" | "compose">()
			.notNull(),
		stopRunningBuild: boolean("stop_running_build").notNull().default(false),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
);
