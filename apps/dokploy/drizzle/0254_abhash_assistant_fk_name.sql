-- 0244 asked for a 66-character name; Postgres cut it to 63, so the long
-- name never existed. End with exactly one key, under the short name.
DO $$
DECLARE
	cut_name constant text := 'abhash_assistant_message_thread_id_abhash_assistant_thread_id_f';
	has_cut boolean := EXISTS (SELECT 1 FROM pg_constraint WHERE conname = cut_name);
	has_short boolean := EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'abhash_asst_msg_thread_fk');
BEGIN
	IF has_cut AND has_short THEN
		EXECUTE format('ALTER TABLE "abhash_assistant_message" DROP CONSTRAINT %I', cut_name);
	ELSIF has_cut THEN
		EXECUTE format('ALTER TABLE "abhash_assistant_message" RENAME CONSTRAINT %I TO "abhash_asst_msg_thread_fk"', cut_name);
	ELSIF NOT has_short THEN
		ALTER TABLE "abhash_assistant_message" ADD CONSTRAINT "abhash_asst_msg_thread_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."abhash_assistant_thread"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
