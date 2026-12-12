-- One row per server cleanup (scheduled, disk pressure or by hand) with what
-- it freed. Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_cleanup_run" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"server_id" text,
	"trigger" text NOT NULL,
	"status" text DEFAULT 'done' NOT NULL,
	"disk_before" integer,
	"disk_after" integer,
	"threshold" integer,
	"freed" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"freed_bytes" bigint DEFAULT 0 NOT NULL,
	"message" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_cleanup_run" ADD CONSTRAINT "abhash_cleanup_run_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_cleanup_run" ADD CONSTRAINT "abhash_cleanup_run_server_id_server_serverId_fk" FOREIGN KEY ("server_id") REFERENCES "public"."server"("serverId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_cleanup_run_target_idx" ON "abhash_cleanup_run" USING btree ("organization_id","server_id","created_at");
