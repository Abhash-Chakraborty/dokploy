-- A server can build, deploy or both, and an application can build on the
-- Dokploy host or on the least busy build server. Safe to run again.
ALTER TYPE "public"."serverType" ADD VALUE IF NOT EXISTS 'both';--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN IF NOT EXISTS "buildPlacement" text;
