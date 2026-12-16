import {
	boolean,
	foreignKey,
	index,
	integer,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { backups } from "./backups";
import { volumeBackups } from "./volume-backups";

/**
 * One row per check of a backup: a full verify (restored into a scratch
 * target) or the monthly check (exists, recent, non-empty, sane header).
 */
export const abhashBackupVerification = pgTable(
	"abhash_backup_verification",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		backupId: text("backup_id"),
		volumeBackupId: text("volume_backup_id"),
		kind: text("kind").$type<"verify" | "check">().notNull(),
		file: text("file"),
		passed: boolean("passed").notNull(),
		detail: text("detail").notNull(),
		durationMs: integer("duration_ms").notNull().default(0),
		checkedAt: timestamp("checked_at").defaultNow().notNull(),
	},
	(t) => [
		// Generated names run past Postgres' 63 characters.
		foreignKey({
			name: "abhash_backup_verification_backup_fk",
			columns: [t.backupId],
			foreignColumns: [backups.backupId],
		}).onDelete("cascade"),
		foreignKey({
			name: "abhash_backup_verification_volume_fk",
			columns: [t.volumeBackupId],
			foreignColumns: [volumeBackups.volumeBackupId],
		}).onDelete("cascade"),
		index("abhash_backup_verification_backup_idx").on(t.backupId),
		index("abhash_backup_verification_volume_idx").on(t.volumeBackupId),
	],
);
