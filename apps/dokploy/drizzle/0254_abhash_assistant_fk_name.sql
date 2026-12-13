-- 0244 asked for a 66-character name; Postgres cut it to 63, so the long
-- name never existed. Rename whichever form is there, or add the key.
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'abhash_assistant_message_thread_id_abhash_assistant_thread_id_f') THEN
		ALTER TABLE "abhash_assistant_message" RENAME CONSTRAINT "abhash_assistant_message_thread_id_abhash_assistant_thread_id_f" TO "abhash_asst_msg_thread_fk";
	ELSIF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'abhash_asst_msg_thread_fk') THEN
		ALTER TABLE "abhash_assistant_message" ADD CONSTRAINT "abhash_asst_msg_thread_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."abhash_assistant_thread"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
