-- Upkeep: disk samples, memory samples and recovery drills. Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_disk_sample" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"server_id" text,
	"used_bytes" bigint NOT NULL,
	"total_bytes" bigint NOT NULL,
	"breakdown" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "abhash_recovery_drill" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"backup_id" text,
	"file" text,
	"status" text DEFAULT 'running' NOT NULL,
	"trigger" text DEFAULT 'manual' NOT NULL,
	"checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"duration_ms" integer,
	"error" text,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"finished_at" timestamp
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "abhash_usage_sample" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text,
	"app_name" text NOT NULL,
	"memory_bytes" bigint NOT NULL,
	"cpu_percent" real DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_disk_sample" ADD CONSTRAINT "abhash_disk_sample_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_disk_sample" ADD CONSTRAINT "abhash_disk_sample_server_id_server_serverId_fk" FOREIGN KEY ("server_id") REFERENCES "public"."server"("serverId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_recovery_drill" ADD CONSTRAINT "abhash_recovery_drill_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_usage_sample" ADD CONSTRAINT "abhash_usage_sample_server_id_server_serverId_fk" FOREIGN KEY ("server_id") REFERENCES "public"."server"("serverId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_disk_sample_target_idx" ON "abhash_disk_sample" USING btree ("organization_id","server_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_recovery_drill_org_idx" ON "abhash_recovery_drill" USING btree ("organization_id","started_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_usage_sample_app_idx" ON "abhash_usage_sample" USING btree ("app_name","created_at");
