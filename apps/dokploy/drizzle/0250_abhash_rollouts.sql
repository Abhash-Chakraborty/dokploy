-- Deploy strategies (rolling, blue-green, canary), release commands, draining and rollout timelines. Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_rollout_timeline" (
	"deployment_id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"strategy" text NOT NULL,
	"phase" text NOT NULL,
	"events" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"points" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "strategy" text DEFAULT 'rolling' NOT NULL;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "canary_steps" jsonb DEFAULT '[5,25,50,100]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "canary_step_minutes" integer DEFAULT 3 NOT NULL;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "canary_sticky" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "canary_max_error_percent" real DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "canary_error_ratio" real DEFAULT 2 NOT NULL;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "canary_latency_ratio" real DEFAULT 1.5 NOT NULL;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "canary_min_requests" integer DEFAULT 20 NOT NULL;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "canary_low_traffic" text DEFAULT 'continue' NOT NULL;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "release_command" text;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "release_timeout_seconds" integer DEFAULT 600 NOT NULL;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "drain_seconds" integer DEFAULT 30 NOT NULL;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "canary_step" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "canary_weight" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "canary_paused" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "step_started_at" timestamp;
--> statement-breakpoint
ALTER TABLE "abhash_blue_green" ADD COLUMN IF NOT EXISTS "points" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
-- Apps that had blue-green on keep it as their strategy.
UPDATE "abhash_blue_green" SET "strategy" = 'blue_green' WHERE "enabled" = true AND "strategy" = 'rolling';
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_rollout_timeline" ADD CONSTRAINT "abhash_rollout_timeline_deployment_id_deployment_deploymentId_fk" FOREIGN KEY ("deployment_id") REFERENCES "public"."deployment"("deploymentId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_rollout_timeline" ADD CONSTRAINT "abhash_rollout_timeline_application_id_application_applicationId_fk" FOREIGN KEY ("application_id") REFERENCES "public"."application"("applicationId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
