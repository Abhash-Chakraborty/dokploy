-- External members: an end date, a sponsor and a note per member of an organization. Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_member_external" (
	"member_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"expires_at" timestamp,
	"sponsor_user_id" text,
	"note" text,
	"reminded" boolean DEFAULT false NOT NULL,
	"ended_at" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_member_external" ADD CONSTRAINT "abhash_member_external_member_id_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."member"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_member_external" ADD CONSTRAINT "abhash_member_external_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_member_external" ADD CONSTRAINT "abhash_member_external_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_member_external" ADD CONSTRAINT "abhash_member_external_sponsor_user_id_user_id_fk" FOREIGN KEY ("sponsor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_member_external_org_idx" ON "abhash_member_external" USING btree ("organization_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_member_external_expires_idx" ON "abhash_member_external" USING btree ("expires_at");
