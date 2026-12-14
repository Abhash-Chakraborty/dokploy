-- The reachability check around firewall applies, and the hourly check for traffic between containers blocked by DOKPLOY-FW. Safe to run again.
ALTER TABLE "abhash_server_firewall" ADD COLUMN IF NOT EXISTS "last_check" jsonb;--> statement-breakpoint
ALTER TABLE "abhash_server_firewall" ADD COLUMN IF NOT EXISTS "internal_blocked_at" timestamp;--> statement-breakpoint
ALTER TABLE "abhash_server_firewall" ADD COLUMN IF NOT EXISTS "internal_blocked" text;--> statement-breakpoint
ALTER TABLE "abhash_server_firewall" ADD COLUMN IF NOT EXISTS "internal_counters" jsonb;
