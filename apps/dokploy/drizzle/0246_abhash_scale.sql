-- Database pool, autoscaling, replicas and database moves. Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_database_pool" (
	"server_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"added_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "abhash_autoscale" (
	"application_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"min_replicas" integer DEFAULT 1 NOT NULL,
	"max_replicas" integer DEFAULT 3 NOT NULL,
	"cpu_target" integer,
	"memory_target" integer,
	"cooldown_seconds" integer DEFAULT 300 NOT NULL,
	"last_scaled_at" timestamp,
	"decisions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "abhash_database_replica" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"engine" text NOT NULL,
	"primary_id" text NOT NULL,
	"server_id" text,
	"app_name" text NOT NULL,
	"volume_name" text NOT NULL,
	"status" text DEFAULT 'creating' NOT NULL,
	"message" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"promoted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "abhash_database_move" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"engine" text NOT NULL,
	"database_id" text NOT NULL,
	"from_server_id" text,
	"to_server_id" text,
	"method" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"downtime_ms" integer,
	"error" text,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"finished_at" timestamp
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_database_pool" ADD CONSTRAINT "abhash_database_pool_server_id_server_serverId_fk" FOREIGN KEY ("server_id") REFERENCES "public"."server"("serverId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_database_pool" ADD CONSTRAINT "abhash_database_pool_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_database_pool_org_idx" ON "abhash_database_pool" USING btree ("organization_id");
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_autoscale" ADD CONSTRAINT "abhash_autoscale_application_id_application_applicationId_fk" FOREIGN KEY ("application_id") REFERENCES "public"."application"("applicationId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_autoscale" ADD CONSTRAINT "abhash_autoscale_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_database_replica" ADD CONSTRAINT "abhash_database_replica_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_database_replica" ADD CONSTRAINT "abhash_database_replica_server_id_server_serverId_fk" FOREIGN KEY ("server_id") REFERENCES "public"."server"("serverId") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_database_replica_primary_idx" ON "abhash_database_replica" USING btree ("primary_id");
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_database_move" ADD CONSTRAINT "abhash_database_move_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_database_move_db_idx" ON "abhash_database_move" USING btree ("database_id");
