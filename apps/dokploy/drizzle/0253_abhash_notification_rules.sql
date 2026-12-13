-- Notification rules: extra events and projects for a channel that is already connected, plus each channel's picks of Dokploy's own events. Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_notification_events" (
	"notification_id" text PRIMARY KEY NOT NULL,
	"events" text[] DEFAULT '{}' NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "abhash_notification_rule" (
	"id" text PRIMARY KEY NOT NULL,
	"notification_id" text NOT NULL,
	"name" text NOT NULL,
	"events" text[] DEFAULT '{}' NOT NULL,
	"project_ids" text[],
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_notification_events" ADD CONSTRAINT "abhash_notification_events_notification_id_notification_notificationId_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notification"("notificationId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_notification_rule" ADD CONSTRAINT "abhash_notification_rule_notification_id_notification_notificationId_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notification"("notificationId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_notification_rule_channel_idx" ON "abhash_notification_rule" USING btree ("notification_id");
