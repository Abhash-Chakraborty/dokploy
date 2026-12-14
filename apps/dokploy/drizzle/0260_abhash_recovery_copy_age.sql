-- A recovery copy can also go age-encrypted to a backup destination instead of a secret provider. Safe to run again.
ALTER TABLE "abhash_secret_mirror" ALTER COLUMN "vault_provider_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "abhash_secret_mirror" ADD COLUMN IF NOT EXISTS "destination_id" text;--> statement-breakpoint
ALTER TABLE "abhash_secret_mirror" ADD COLUMN IF NOT EXISTS "age_recipient" text;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "abhash_secret_mirror" ADD CONSTRAINT "abhash_secret_mirror_destination_fk" FOREIGN KEY ("destination_id") REFERENCES "public"."destination"("destinationId") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "abhash_secret_mirror_destination_idx" ON "abhash_secret_mirror" USING btree ("destination_id");--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "abhash_secret_mirror" ADD CONSTRAINT "abhash_secret_mirror_one_target" CHECK (num_nonnulls(vault_provider_id, destination_id) = 1);
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
