-- Blue-green deploy settings and run state per application. Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_blue_green" (
	"application_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"health_path" text DEFAULT '/' NOT NULL,
	"health_timeout_seconds" integer DEFAULT 180 NOT NULL,
	"ask_before_switch" boolean DEFAULT false NOT NULL,
	"keep_minutes" integer DEFAULT 10 NOT NULL,
	"active" text DEFAULT 'live' NOT NULL,
	"phase" text DEFAULT 'idle' NOT NULL,
	"message" text,
	"deployment_id" text,
	"preview_host" text,
	"started_at" timestamp,
	"switched_at" timestamp,
	"keep_until" timestamp,
	"finished_at" timestamp,
	"events" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_blue_green" ADD CONSTRAINT "abhash_blue_green_application_id_application_applicationId_fk" FOREIGN KEY ("application_id") REFERENCES "public"."application"("applicationId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_blue_green" ADD CONSTRAINT "abhash_blue_green_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
