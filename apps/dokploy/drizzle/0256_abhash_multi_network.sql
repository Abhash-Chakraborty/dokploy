-- More than one secure network: several active providers with one preferred, and a server can belong to several networks. Existing data keeps its meaning: the active provider becomes the preferred one and each server keeps its one membership. Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_mesh_org" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"multi_network" boolean DEFAULT false NOT NULL,
	"public_fallback" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_mesh_org" ADD CONSTRAINT "abhash_mesh_org_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE "abhash_mesh_provider" ADD COLUMN IF NOT EXISTS "preferred" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- The one active provider of each organization is its preferred one. Only
-- organizations without a preferred provider yet are touched, and only one
-- provider per organization, so a re-run never overrides a choice made since
-- and never trips the one-preferred index.
UPDATE "abhash_mesh_provider" AS p SET "preferred" = true
WHERE p."id" IN (
	SELECT DISTINCT ON (a."organization_id") a."id"
	FROM "abhash_mesh_provider" AS a
	WHERE a."active"
		AND NOT EXISTS (
			SELECT 1 FROM "abhash_mesh_provider" AS q
			WHERE q."organization_id" = a."organization_id" AND q."preferred"
		)
	ORDER BY a."organization_id", a."created_at", a."id"
);
--> statement-breakpoint
DROP INDEX IF EXISTS "abhash_mesh_provider_active_idx";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "abhash_mesh_provider_preferred_idx" ON "abhash_mesh_provider" USING btree ("organization_id") WHERE "abhash_mesh_provider"."preferred";
--> statement-breakpoint
ALTER TABLE "abhash_server_mesh" DROP CONSTRAINT IF EXISTS "abhash_server_mesh_pkey";
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_server_mesh" ADD CONSTRAINT "abhash_server_mesh_server_provider_pk" PRIMARY KEY("server_id","provider_id");
EXCEPTION WHEN invalid_table_definition OR duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_server_mesh_server_idx" ON "abhash_server_mesh" USING btree ("server_id");
--> statement-breakpoint
ALTER TABLE "abhash_server_meta" ADD COLUMN IF NOT EXISTS "connect_path" jsonb;
