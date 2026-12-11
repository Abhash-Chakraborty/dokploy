-- Per-project notification channels and the schedule-failed event. Null or
-- empty projectIds means every project. Safe to run again.
ALTER TABLE "notification" ADD COLUMN IF NOT EXISTS "scheduleFailure" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN IF NOT EXISTS "projectIds" text[];
