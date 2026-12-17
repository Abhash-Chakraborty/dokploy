import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { organization } from "./account";
import { user } from "./user";

/** The parts of the platform that only DevOps may use; see services/abhash/devops. */
export type DevopsArea = "shell" | "network" | "platform" | "access";

export type DevopsAccessStatus = "pending" | "active" | "denied" | "ended";

/**
 * Who may use the DevOps areas besides the owner. A row is a request, a
 * time-boxed grant, or (without an expiry) a standing DevOps mark. Rows are
 * kept after they end, so the list doubles as the history.
 */
export const abhashDevopsAccess = pgTable(
	"abhash_devops_access",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		areas: text("areas").array().$type<DevopsArea[]>().notNull(),
		status: text("status").$type<DevopsAccessStatus>().notNull(),
		reason: text("reason"),
		// Requested or granted length. Null on an active row means no expiry.
		minutes: integer("minutes"),
		expiresAt: timestamp("expires_at"),
		decidedBy: text("decided_by"),
		decidedAt: timestamp("decided_at"),
		createdBy: text("created_by"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => [
		index("abhash_devops_access_user_idx").on(t.organizationId, t.userId),
	],
);
