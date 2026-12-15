-- With per-project access on, nothing keeps the legacy access lists, and service creation used to write the creator's whole computed access into them. Rebuild them from the "@org" bindings they mirror, so turning the engine off or on again never grants what nobody granted. Owners and admins are skipped: their lists are never read. Safe to run again.
UPDATE "member" m SET
	"accesedProjects" = coalesce((
		SELECT array_agg(DISTINCT b."scope_id" ORDER BY b."scope_id") FROM "abhash_role_binding" b
		WHERE b."organization_id" = m."organization_id" AND b."subject_type" = 'user' AND b."subject_id" = m."user_id"
			AND b."source" = 'legacy' AND b."role" = '@org' AND b."scope_type" = 'project'
	), ARRAY[]::text[]),
	"accessedEnvironments" = coalesce((
		SELECT array_agg(DISTINCT b."scope_id" ORDER BY b."scope_id") FROM "abhash_role_binding" b
		WHERE b."organization_id" = m."organization_id" AND b."subject_type" = 'user' AND b."subject_id" = m."user_id"
			AND b."source" = 'legacy' AND b."role" = '@org' AND b."scope_type" = 'environment'
	), ARRAY[]::text[]),
	"accesedServices" = coalesce((
		SELECT array_agg(DISTINCT b."scope_id" ORDER BY b."scope_id") FROM "abhash_role_binding" b
		WHERE b."organization_id" = m."organization_id" AND b."subject_type" = 'user' AND b."subject_id" = m."user_id"
			AND b."source" = 'legacy' AND b."role" = '@org' AND b."scope_type" = 'service'
	), ARRAY[]::text[]),
	"accessedServers" = coalesce((
		SELECT array_agg(DISTINCT b."scope_id" ORDER BY b."scope_id") FROM "abhash_role_binding" b
		WHERE b."organization_id" = m."organization_id" AND b."subject_type" = 'user' AND b."subject_id" = m."user_id"
			AND b."source" = 'legacy' AND b."role" = '@org' AND b."scope_type" = 'server'
	), ARRAY[]::text[]),
	"accessedGitProviders" = coalesce((
		SELECT array_agg(DISTINCT b."scope_id" ORDER BY b."scope_id") FROM "abhash_role_binding" b
		WHERE b."organization_id" = m."organization_id" AND b."subject_type" = 'user' AND b."subject_id" = m."user_id"
			AND b."source" = 'legacy' AND b."role" = '@org' AND b."scope_type" = 'gitProvider'
	), ARRAY[]::text[])
WHERE m."role" NOT IN ('owner', 'admin')
	AND EXISTS (SELECT 1 FROM "abhash_settings" s WHERE s."key" = 'rbac.v2' AND s."value" = 'true'::jsonb);
