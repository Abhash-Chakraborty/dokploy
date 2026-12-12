-- Every workflow job of connected repositories, and the two CI alert
-- events on notification channels. Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_ci_job" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"github_id" text,
	"repo" text NOT NULL,
	"repo_key" text NOT NULL,
	"default_branch" text,
	"workflow_name" text,
	"job_name" text,
	"run_id" bigint NOT NULL,
	"run_attempt" integer DEFAULT 1 NOT NULL,
	"job_id" bigint NOT NULL,
	"head_sha" text,
	"branch" text,
	"event" text,
	"pr_number" integer,
	"actor" text,
	"html_url" text,
	"labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"runner_kind" text,
	"runner_name" text,
	"server_id" text,
	"server_name" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"conclusion" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"started_at" timestamp,
	"completed_at" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"queue_seconds" integer,
	"duration_seconds" integer,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"failure" jsonb,
	"log_state" text DEFAULT 'none' NOT NULL,
	"log_path" text,
	"log_size" integer,
	"log_error" text,
	"flaky" boolean DEFAULT false NOT NULL,
	"explanation" jsonb
);
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN IF NOT EXISTS "ciFailure" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN IF NOT EXISTS "ciFailingRepeatedly" boolean DEFAULT false NOT NULL;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_ci_job" ADD CONSTRAINT "abhash_ci_job_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "abhash_ci_job_job_id_idx" ON "abhash_ci_job" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_ci_job_org_created_idx" ON "abhash_ci_job" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_ci_job_repo_idx" ON "abhash_ci_job" USING btree ("organization_id","repo_key","branch","completed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_ci_job_sha_idx" ON "abhash_ci_job" USING btree ("repo_key","head_sha");
