-- A server's public addresses, for public DNS. A server joined over a mesh is registered with its mesh address, which the internet can't reach. Safe to run again.
ALTER TABLE "abhash_server_meta" ADD COLUMN IF NOT EXISTS "public_ipv4" text;--> statement-breakpoint
ALTER TABLE "abhash_server_meta" ADD COLUMN IF NOT EXISTS "public_ipv6" text;--> statement-breakpoint
ALTER TABLE "abhash_server_meta" ADD COLUMN IF NOT EXISTS "public_ip_source" text;--> statement-breakpoint
ALTER TABLE "abhash_server_meta" ADD COLUMN IF NOT EXISTS "public_ip_checked_at" timestamp;
