-- Values and names become separate rights: roles that could read variables
-- keep seeing values through the new "reveal" action. Vault secrets get an
-- access list. Safe to run again.
ALTER TABLE "abhash_secret" ADD COLUMN IF NOT EXISTS "access" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "organization_role" AS r
SET "permission" = (
	SELECT jsonb_object_agg(
		e.key,
		CASE
			WHEN e.key IN ('envVars', 'projectEnvVars', 'environmentEnvVars')
				AND jsonb_typeof(e.value) = 'array'
				AND e.value ? 'read'
				AND NOT e.value ? 'reveal'
			THEN e.value || '["reveal"]'::jsonb
			ELSE e.value
		END
	)::text
	FROM jsonb_each(r."permission"::jsonb) AS e
)
WHERE r."permission" IS NOT NULL
	AND r."permission" <> ''
	AND left(ltrim(r."permission"), 1) = '{'
	AND EXISTS (
		SELECT 1 FROM jsonb_each(r."permission"::jsonb) AS e
		WHERE e.key IN ('envVars', 'projectEnvVars', 'environmentEnvVars')
			AND jsonb_typeof(e.value) = 'array'
			AND e.value ? 'read'
			AND NOT e.value ? 'reveal'
	);
