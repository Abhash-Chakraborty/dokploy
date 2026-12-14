-- Copies of the vault and the recovery keys in a secret provider such as 1Password, pushed on every change. Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_secret_mirror" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"vault_provider_id" text NOT NULL,
	"target" text NOT NULL,
	"target_name" text DEFAULT '' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"include_recovery" boolean DEFAULT true NOT NULL,
	"include_secrets" boolean DEFAULT true NOT NULL,
	"last_synced_at" timestamp,
	"last_error" text,
	"failing_since" timestamp,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp,
	"failure_notified_at" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "abhash_secret_mirror_item" (
	"mirror_id" text NOT NULL,
	"item_key" text NOT NULL,
	"remote_id" text,
	"title" text DEFAULT '' NOT NULL,
	"digest" text,
	"synced_at" timestamp,
	"error" text,
	CONSTRAINT "abhash_secret_mirror_item_mirror_id_item_key_pk" PRIMARY KEY("mirror_id","item_key")
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_secret_mirror" ADD CONSTRAINT "abhash_secret_mirror_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_secret_mirror" ADD CONSTRAINT "abhash_secret_mirror_provider_fk" FOREIGN KEY ("vault_provider_id") REFERENCES "public"."vault_provider"("vaultProviderId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_secret_mirror_item" ADD CONSTRAINT "abhash_secret_mirror_item_mirror_id_abhash_secret_mirror_id_fk" FOREIGN KEY ("mirror_id") REFERENCES "public"."abhash_secret_mirror"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "abhash_secret_mirror_provider_idx" ON "abhash_secret_mirror" USING btree ("vault_provider_id");
