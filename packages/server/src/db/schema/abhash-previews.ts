import {
	boolean,
	index,
	integer,
	pgTable,
	real,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { applications } from "./application";
import { compose } from "./compose";
import { deployments } from "./deployment";
import { previewDeployments } from "./preview-deployments";

export type PreviewStatus = "pending" | "done" | "failed" | "skipped";
export type PreviewSourceKind = "domain" | "container" | "host-port";

/**
 * Previews of a deployment's live site at desktop and phone size, taken
 * after it finishes. The files live under BASE_PATH/previews/<deploymentId>;
 * the diffs compare against the previous capture of the same service.
 * `url` is what the preview was taken of: a domain URL, a published host
 * address, or `service:port` for a container reached on its own network.
 */
export const abhashDeploymentPreview = pgTable(
	"abhash_deployment_preview",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		deploymentId: text("deployment_id")
			.notNull()
			.references(() => deployments.deploymentId, { onDelete: "cascade" }),
		applicationId: text("application_id").references(
			() => applications.applicationId,
			{ onDelete: "cascade" },
		),
		composeId: text("compose_id").references(() => compose.composeId, {
			onDelete: "cascade",
		}),
		previewDeploymentId: text("preview_deployment_id").references(
			() => previewDeployments.previewDeploymentId,
			{ onDelete: "cascade" },
		),
		url: text("url"),
		source: text("source").$type<PreviewSourceKind>(),
		status: text("status").$type<PreviewStatus>().notNull().default("pending"),
		error: text("error"),
		title: text("title"),
		httpStatus: integer("http_status"),
		desktopBytes: integer("desktop_bytes"),
		mobileBytes: integer("mobile_bytes"),
		desktopDiff: real("desktop_diff"),
		mobileDiff: real("mobile_diff"),
		durationMs: integer("duration_ms"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		capturedAt: timestamp("captured_at"),
	},
	(table) => [
		uniqueIndex("abhash_deployment_preview_deployment").on(table.deploymentId),
		index("abhash_deployment_preview_application").on(
			table.applicationId,
			table.createdAt,
		),
		index("abhash_deployment_preview_compose").on(
			table.composeId,
			table.createdAt,
		),
	],
);

/** Per-service choices; a service without a row takes the defaults. */
export const abhashPreviewSettings = pgTable("abhash_preview_settings", {
	serviceId: text("service_id").primaryKey(),
	enabled: boolean("enabled").notNull().default(true),
	path: text("path").notNull().default("/"),
	settleMs: integer("settle_ms").notNull().default(1500),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
