-- Screenshots taken after each deployment, and per-service preview choices.
-- Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_deployment_preview" (
	"id" text PRIMARY KEY NOT NULL,
	"deployment_id" text NOT NULL,
	"application_id" text,
	"compose_id" text,
	"preview_deployment_id" text,
	"url" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"title" text,
	"http_status" integer,
	"desktop_bytes" integer,
	"mobile_bytes" integer,
	"desktop_diff" real,
	"mobile_diff" real,
	"duration_ms" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"captured_at" timestamp
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "abhash_preview_settings" (
	"service_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"path" text DEFAULT '/' NOT NULL,
	"settle_ms" integer DEFAULT 1500 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_deployment_preview" ADD CONSTRAINT "abhash_deployment_preview_deployment_id_deployment_deploymentId_fk" FOREIGN KEY ("deployment_id") REFERENCES "public"."deployment"("deploymentId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_deployment_preview" ADD CONSTRAINT "abhash_deployment_preview_application_id_application_applicationId_fk" FOREIGN KEY ("application_id") REFERENCES "public"."application"("applicationId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_deployment_preview" ADD CONSTRAINT "abhash_deployment_preview_compose_id_compose_composeId_fk" FOREIGN KEY ("compose_id") REFERENCES "public"."compose"("composeId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_deployment_preview" ADD CONSTRAINT "abhash_deployment_preview_preview_deployment_id_preview_deployments_previewDeploymentId_fk" FOREIGN KEY ("preview_deployment_id") REFERENCES "public"."preview_deployments"("previewDeploymentId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "abhash_deployment_preview_deployment" ON "abhash_deployment_preview" USING btree ("deployment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_deployment_preview_application" ON "abhash_deployment_preview" USING btree ("application_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_deployment_preview_compose" ON "abhash_deployment_preview" USING btree ("compose_id","created_at");