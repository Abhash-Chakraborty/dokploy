-- Assistant chats, kept per person so a conversation survives a reload.
-- Safe to run again.
CREATE TABLE IF NOT EXISTS "abhash_assistant_thread" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"title" text DEFAULT 'New chat' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "abhash_assistant_message" (
	"id" text PRIMARY KEY NOT NULL,
	"thread_id" text NOT NULL,
	"position" integer NOT NULL,
	"role" text NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"parts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_assistant_thread" ADD CONSTRAINT "abhash_assistant_thread_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_assistant_thread" ADD CONSTRAINT "abhash_assistant_thread_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "abhash_assistant_message" ADD CONSTRAINT "abhash_assistant_message_thread_id_abhash_assistant_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."abhash_assistant_thread"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_assistant_thread_owner_idx" ON "abhash_assistant_thread" USING btree ("organization_id","user_id","updated_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "abhash_assistant_message_thread_idx" ON "abhash_assistant_message" USING btree ("thread_id","position");
