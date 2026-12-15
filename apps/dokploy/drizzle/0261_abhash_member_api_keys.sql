-- Lets an admin switch off one member's personal API keys under role bindings. Safe to run again.
ALTER TABLE "abhash_member_meta" ADD COLUMN IF NOT EXISTS "api_keys_off" boolean DEFAULT false NOT NULL;
