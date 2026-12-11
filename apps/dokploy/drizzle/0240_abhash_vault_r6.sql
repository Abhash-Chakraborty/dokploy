-- Vault R6: usage counts, rotation reminders, organization variables and
-- three more external providers. Safe to run again.
ALTER TYPE "public"."VaultProviderType" ADD VALUE IF NOT EXISTS 'onepassword';--> statement-breakpoint
ALTER TYPE "public"."VaultProviderType" ADD VALUE IF NOT EXISTS 'bitwarden';--> statement-breakpoint
ALTER TYPE "public"."VaultProviderType" ADD VALUE IF NOT EXISTS 'vaultwarden';--> statement-breakpoint
ALTER TABLE "abhash_secret" ADD COLUMN IF NOT EXISTS "resolve_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "abhash_secret" ADD COLUMN IF NOT EXISTS "rotated_at" timestamp;--> statement-breakpoint
ALTER TABLE "abhash_secret" ADD COLUMN IF NOT EXISTS "reminders" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "abhash_secret_usage" ADD COLUMN IF NOT EXISTS "resolve_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "abhash_org_variables" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"env" text DEFAULT '' NOT NULL,
	"updated_by" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_org_variables" ADD CONSTRAINT "abhash_org_variables_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;
