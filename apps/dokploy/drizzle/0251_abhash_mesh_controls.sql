-- Network controls: the policy file's history, the repository it can live in, and Dokploy's own peer. Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_mesh_policy_version" (
	"id" text PRIMARY KEY NOT NULL,
	"provider_id" text NOT NULL,
	"content" text NOT NULL,
	"hash" text NOT NULL,
	"etag" text,
	"source" text NOT NULL,
	"actor" text,
	"note" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "abhash_mesh_provider" ADD COLUMN IF NOT EXISTS "control_peer_id" text;
--> statement-breakpoint
ALTER TABLE "abhash_mesh_provider" ADD COLUMN IF NOT EXISTS "policy_repo" jsonb;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_mesh_policy_version" ADD CONSTRAINT "abhash_mesh_policy_version_provider_id_abhash_mesh_provider_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."abhash_mesh_provider"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_mesh_policy_version_provider_idx" ON "abhash_mesh_policy_version" USING btree ("provider_id","created_at");
