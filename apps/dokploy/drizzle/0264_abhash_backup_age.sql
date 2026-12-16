-- Backups encrypted with age to the master key (or a destination's own key), and the results of verifying them. Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_backup_verification" (
	"id" text PRIMARY KEY NOT NULL,
	"backup_id" text,
	"volume_backup_id" text,
	"kind" text NOT NULL,
	"file" text,
	"passed" boolean NOT NULL,
	"detail" text NOT NULL,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"checked_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "destination" ADD COLUMN IF NOT EXISTS "ageEncryption" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "destination" ADD COLUMN IF NOT EXISTS "ageRecipient" text;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "abhash_backup_verification" ADD CONSTRAINT "abhash_backup_verification_backup_fk" FOREIGN KEY ("backup_id") REFERENCES "public"."backup"("backupId") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "abhash_backup_verification" ADD CONSTRAINT "abhash_backup_verification_volume_fk" FOREIGN KEY ("volume_backup_id") REFERENCES "public"."volume_backup"("volumeBackupId") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_backup_verification_backup_idx" ON "abhash_backup_verification" USING btree ("backup_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_backup_verification_volume_idx" ON "abhash_backup_verification" USING btree ("volume_backup_id");
