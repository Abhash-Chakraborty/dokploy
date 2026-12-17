-- The bell's inbox: one row per person per event. Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_inbox" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"event" text NOT NULL,
	"title" text NOT NULL,
	"facts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"severity" text NOT NULL,
	"link" text,
	"ref" text,
	"read_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "abhash_inbox" ADD CONSTRAINT "abhash_inbox_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "abhash_inbox" ADD CONSTRAINT "abhash_inbox_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_inbox_user_idx" ON "abhash_inbox" USING btree ("user_id","organization_id","created_at");
