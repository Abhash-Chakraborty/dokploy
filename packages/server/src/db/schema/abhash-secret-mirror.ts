import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	foreignKey,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { organization } from "./account";
import { destinations } from "./destination";
import { vaultProvider } from "./vault-provider";

/**
 * A secret provider that Dokploy writes a copy to: the recovery keys and,
 * optionally, every vault secret. Pushed whenever something changes, never
 * on a timer; a failed push is retried with backoff from nextAttemptAt.
 */
export const abhashSecretMirror = pgTable(
	"abhash_secret_mirror",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		// A copy goes either to a secret provider or, age-encrypted, to a
		// backup destination; exactly one of the two is set.
		vaultProviderId: text("vault_provider_id"),
		destinationId: text("destination_id"),
		// Public key the destination copy is encrypted to. The private key is
		// shown to the owner once and never stored: kept here, anyone with this
		// database and the bucket keys could read the copy.
		ageRecipient: text("age_recipient"),
		// Where items go inside the provider, e.g. a 1Password vault id.
		target: text("target").notNull(),
		targetName: text("target_name").notNull().default(""),
		enabled: boolean("enabled").notNull().default(true),
		includeRecovery: boolean("include_recovery").notNull().default(true),
		includeSecrets: boolean("include_secrets").notNull().default(true),
		lastSyncedAt: timestamp("last_synced_at"),
		lastError: text("last_error"),
		failingSince: timestamp("failing_since"),
		failedAttempts: integer("failed_attempts").notNull().default(0),
		nextAttemptAt: timestamp("next_attempt_at"),
		// Set when the failure was notified, so a long outage sends one message.
		failureNotifiedAt: timestamp("failure_notified_at"),
		createdBy: text("created_by"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
	(t) => [
		uniqueIndex("abhash_secret_mirror_provider_idx").on(t.vaultProviderId),
		// The generated name is longer than Postgres' 63 characters.
		foreignKey({
			name: "abhash_secret_mirror_provider_fk",
			columns: [t.vaultProviderId],
			foreignColumns: [vaultProvider.vaultProviderId],
		}).onDelete("cascade"),
		uniqueIndex("abhash_secret_mirror_destination_idx").on(t.destinationId),
		foreignKey({
			name: "abhash_secret_mirror_destination_fk",
			columns: [t.destinationId],
			foreignColumns: [destinations.destinationId],
		}).onDelete("cascade"),
		check(
			"abhash_secret_mirror_one_target",
			sql`num_nonnulls(vault_provider_id, destination_id) = 1`,
		),
	],
);

/** One item Dokploy owns at the provider, and what was last written to it. */
export const abhashSecretMirrorItem = pgTable(
	"abhash_secret_mirror_item",
	{
		mirrorId: text("mirror_id")
			.notNull()
			.references(() => abhashSecretMirror.id, { onDelete: "cascade" }),
		// "recovery", "destination:<id>" or "secret:<id>".
		itemKey: text("item_key").notNull(),
		remoteId: text("remote_id"),
		title: text("title").notNull().default(""),
		// HMAC of the pushed content under a key from the vault keyring, so an
		// unchanged item is skipped without keeping anything guessable here.
		digest: text("digest"),
		syncedAt: timestamp("synced_at"),
		error: text("error"),
	},
	(t) => [primaryKey({ columns: [t.mirrorId, t.itemKey] })],
);
