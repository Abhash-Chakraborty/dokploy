-- The security baseline: what it applied on each server and the host, ports kept open, opt-outs and drift. Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_server_baseline" (
	"target" text PRIMARY KEY NOT NULL,
	"server_id" text,
	"organization_id" text NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"last_result" jsonb,
	"opted_out" boolean DEFAULT false NOT NULL,
	"disabled_pieces" text[] DEFAULT '{}' NOT NULL,
	"kept_ports" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"open_databases" text[] DEFAULT '{}' NOT NULL,
	"password_off" boolean DEFAULT false NOT NULL,
	"drift_action" text DEFAULT 'notify' NOT NULL,
	"last_drift" jsonb,
	"applied_at" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_server_baseline" ADD CONSTRAINT "abhash_server_baseline_server_id_server_serverId_fk" FOREIGN KEY ("server_id") REFERENCES "public"."server"("serverId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_server_baseline" ADD CONSTRAINT "abhash_server_baseline_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_server_baseline_org_idx" ON "abhash_server_baseline" USING btree ("organization_id");
