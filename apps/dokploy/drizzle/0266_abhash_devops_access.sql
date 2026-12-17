-- Who may use the DevOps areas besides the owner: requests, time-boxed grants and standing DevOps marks. Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_devops_access" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"areas" text[] NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"minutes" integer,
	"expires_at" timestamp,
	"decided_by" text,
	"decided_at" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "abhash_devops_access" ADD CONSTRAINT "abhash_devops_access_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "abhash_devops_access" ADD CONSTRAINT "abhash_devops_access_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_devops_access_user_idx" ON "abhash_devops_access" USING btree ("organization_id","user_id");
