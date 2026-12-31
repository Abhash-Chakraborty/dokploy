-- Upstream's 0213 to 0229 share their numbers with this fork's migrations and
-- are older than its latest one, so no database would run them. This replays
-- them; every statement is safe to run twice.
ALTER TABLE "organization" ADD COLUMN IF NOT EXISTS "sign_in_requirement" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "auth_method" text;--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "auth_provider_id" text;--> statement-breakpoint
DO $$ BEGIN
	CREATE TYPE "public"."agentMetricType" AS ENUM('1m', '10m', '20m', '120m', '480m');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_metric" (
	"id" serial PRIMARY KEY NOT NULL,
	"serverId" text,
	"type" "agentMetricType" NOT NULL,
	"info" jsonb NOT NULL,
	"host" jsonb NOT NULL,
	"containers" jsonb NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "server" ADD COLUMN IF NOT EXISTS "agentConfig" jsonb DEFAULT '{"url":"","token":"","interval":60,"headers":"","retentionDays":30,"thresholds":{"cpu":0,"memory":0}}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "webServerSettings" ADD COLUMN IF NOT EXISTS "agentConfig" jsonb DEFAULT '{"url":"","token":"","interval":60,"headers":"","retentionDays":30,"thresholds":{"cpu":0,"memory":0}}'::jsonb NOT NULL;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "agent_metric" ADD CONSTRAINT "agent_metric_serverId_server_serverId_fk" FOREIGN KEY ("serverId") REFERENCES "public"."server"("serverId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agentMetric_serverId_type_createdAt_idx" ON "agent_metric" USING btree ("serverId","type","createdAt");--> statement-breakpoint
ALTER TYPE "public"."sourceType" ADD VALUE IF NOT EXISTS 'azure-devops' BEFORE 'drop';--> statement-breakpoint
ALTER TYPE "public"."sourceTypeCompose" ADD VALUE IF NOT EXISTS 'azure-devops' BEFORE 'raw';--> statement-breakpoint
ALTER TYPE "public"."gitProviderType" ADD VALUE IF NOT EXISTS 'azure-devops';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "azure_devops" (
	"azureDevopsId" text PRIMARY KEY NOT NULL,
	"organizationUrl" text NOT NULL,
	"personalAccessToken" text NOT NULL,
	"gitProviderId" text NOT NULL
);--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN IF NOT EXISTS "azureDevopsProject" text;--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN IF NOT EXISTS "azureDevopsRepository" text;--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN IF NOT EXISTS "azureDevopsBranch" text;--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN IF NOT EXISTS "azureDevopsBuildPath" text DEFAULT '/';--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN IF NOT EXISTS "azureDevopsId" text;--> statement-breakpoint
ALTER TABLE "compose" ADD COLUMN IF NOT EXISTS "azureDevopsProject" text;--> statement-breakpoint
ALTER TABLE "compose" ADD COLUMN IF NOT EXISTS "azureDevopsRepository" text;--> statement-breakpoint
ALTER TABLE "compose" ADD COLUMN IF NOT EXISTS "azureDevopsBranch" text;--> statement-breakpoint
ALTER TABLE "compose" ADD COLUMN IF NOT EXISTS "azureDevopsId" text;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "azure_devops" ADD CONSTRAINT "azure_devops_gitProviderId_git_provider_gitProviderId_fk" FOREIGN KEY ("gitProviderId") REFERENCES "public"."git_provider"("gitProviderId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "application" ADD CONSTRAINT "application_azureDevopsId_azure_devops_azureDevopsId_fk" FOREIGN KEY ("azureDevopsId") REFERENCES "public"."azure_devops"("azureDevopsId") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "compose" ADD CONSTRAINT "compose_azureDevopsId_azure_devops_azureDevopsId_fk" FOREIGN KEY ("azureDevopsId") REFERENCES "public"."azure_devops"("azureDevopsId") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
ALTER TABLE "webServerSettings" ADD COLUMN IF NOT EXISTS "s3EnvAuthOrganizationId" text;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "webServerSettings" ADD CONSTRAINT "webServerSettings_s3EnvAuthOrganizationId_organization_id_fk" FOREIGN KEY ("s3EnvAuthOrganizationId") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
ALTER TABLE "git_provider" ADD COLUMN IF NOT EXISTS "excludedRepositories" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "resource_limit_profile" (
	"resourceLimitProfileId" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"organizationId" text NOT NULL,
	"appliesToLocalServer" boolean DEFAULT false NOT NULL,
	"limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"createdAt" text NOT NULL,
	CONSTRAINT "resource_limit_profile_org_name_unique" UNIQUE("organizationId","name")
);--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN IF NOT EXISTS "resourceLimitsOverride" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "compose" ADD COLUMN IF NOT EXISTS "resourceLimitsOverride" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "compose" ADD COLUMN IF NOT EXISTS "overrideMemoryLimit" text;--> statement-breakpoint
ALTER TABLE "compose" ADD COLUMN IF NOT EXISTS "overrideCpuLimit" text;--> statement-breakpoint
ALTER TABLE "libsql" ADD COLUMN IF NOT EXISTS "resourceLimitsOverride" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mariadb" ADD COLUMN IF NOT EXISTS "resourceLimitsOverride" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mongo" ADD COLUMN IF NOT EXISTS "resourceLimitsOverride" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mysql" ADD COLUMN IF NOT EXISTS "resourceLimitsOverride" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "postgres" ADD COLUMN IF NOT EXISTS "resourceLimitsOverride" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "redis" ADD COLUMN IF NOT EXISTS "resourceLimitsOverride" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "server" ADD COLUMN IF NOT EXISTS "resourceLimitProfileId" text;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "resource_limit_profile" ADD CONSTRAINT "resource_limit_profile_organizationId_organization_id_fk" FOREIGN KEY ("organizationId") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "resource_limit_profile_local_server_unique" ON "resource_limit_profile" USING btree ("organizationId") WHERE "resource_limit_profile"."appliesToLocalServer";--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "server" ADD CONSTRAINT "server_resourceLimitProfileId_resource_limit_profile_resourceLimitProfileId_fk" FOREIGN KEY ("resourceLimitProfileId") REFERENCES "public"."resource_limit_profile"("resourceLimitProfileId") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_access_token" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text,
	"client_id" text NOT NULL,
	"session_id" text,
	"user_id" text,
	"reference_id" text,
	"authorization_code_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"refresh_id" text,
	"expires_at" timestamp,
	"created_at" timestamp,
	"revoked" timestamp,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL,
	CONSTRAINT "oauth_access_token_token_unique" UNIQUE("token")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_client" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"client_secret" text,
	"client_discovery_id" text,
	"disabled" boolean DEFAULT false,
	"skip_consent" boolean,
	"enable_end_session" boolean,
	"subject_type" text,
	"scopes" text[],
	"client_credentials_scopes" text[] DEFAULT '{}',
	"user_id" text,
	"created_at" timestamp,
	"updated_at" timestamp,
	"name" text,
	"uri" text,
	"icon" text,
	"contacts" text[],
	"tos" text,
	"policy" text,
	"software_id" text,
	"software_version" text,
	"software_statement" text,
	"redirect_uris" text[] NOT NULL,
	"post_logout_redirect_uris" text[],
	"backchannel_logout_uri" text,
	"backchannel_logout_session_required" boolean,
	"token_endpoint_auth_method" text,
	"application_type" text,
	"jwks" text,
	"jwks_uri" text,
	"grant_types" text[],
	"response_types" text[],
	"public" boolean,
	"type" text,
	"require_pkce" boolean,
	"dpop_bound_access_tokens" boolean DEFAULT false,
	"reference_id" text,
	"metadata" jsonb,
	CONSTRAINT "oauth_client_client_id_unique" UNIQUE("client_id")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_consent" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"user_id" text,
	"reference_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"scopes" text[] NOT NULL,
	"created_at" timestamp,
	"updated_at" timestamp
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_refresh_token" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"client_id" text NOT NULL,
	"session_id" text,
	"user_id" text NOT NULL,
	"reference_id" text,
	"authorization_code_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"expires_at" timestamp,
	"created_at" timestamp,
	"revoked" timestamp,
	"rotated_at" timestamp,
	"rotation_replay_response" text,
	"rotation_replay_expires_at" timestamp,
	"auth_time" timestamp,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL,
	CONSTRAINT "oauth_refresh_token_token_unique" UNIQUE("token")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_client_assertion" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_client_resource" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"resource_id" text NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_resource" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"name" text NOT NULL,
	"access_token_ttl" integer,
	"refresh_token_ttl" integer,
	"signing_algorithm" text,
	"signing_key_id" text,
	"allowed_scopes" text[],
	"custom_claims" jsonb,
	"dpop_bound_access_tokens_required" boolean DEFAULT false,
	"disabled" boolean DEFAULT false,
	"created_at" timestamp,
	"updated_at" timestamp,
	"policy_version" integer DEFAULT 1,
	"metadata" jsonb,
	CONSTRAINT "oauth_resource_identifier_unique" UNIQUE("identifier")
);--> statement-breakpoint
ALTER TABLE "webServerSettings" ADD COLUMN IF NOT EXISTS "mcpEnabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_refresh_id_oauth_refresh_token_id_fk" FOREIGN KEY ("refresh_id") REFERENCES "public"."oauth_refresh_token"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "oauth_client" ADD CONSTRAINT "oauth_client_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "oauth_consent" ADD CONSTRAINT "oauth_consent_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "oauth_consent" ADD CONSTRAINT "oauth_consent_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauthAccessToken_clientId_idx" ON "oauth_access_token" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauthAccessToken_sessionId_idx" ON "oauth_access_token" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauthAccessToken_userId_idx" ON "oauth_access_token" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauthAccessToken_refreshId_idx" ON "oauth_access_token" USING btree ("refresh_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauthClient_userId_idx" ON "oauth_client" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauthConsent_clientId_idx" ON "oauth_consent" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauthConsent_userId_idx" ON "oauth_consent" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauthRefreshToken_clientId_idx" ON "oauth_refresh_token" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauthRefreshToken_sessionId_idx" ON "oauth_refresh_token" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauthRefreshToken_userId_idx" ON "oauth_refresh_token" USING btree ("user_id");--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "oauth_client_resource" ADD CONSTRAINT "oauth_client_resource_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "oauth_client_resource" ADD CONSTRAINT "oauth_client_resource_resource_id_oauth_resource_identifier_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."oauth_resource"("identifier") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauthAccessToken_authorizationCodeId_idx" ON "oauth_access_token" USING btree ("authorization_code_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "oauthClientResource_clientId_resourceId_uidx" ON "oauth_client_resource" USING btree ("client_id","resource_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauthClientResource_resourceId_idx" ON "oauth_client_resource" USING btree ("resource_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauthRefreshToken_authorizationCodeId_idx" ON "oauth_refresh_token" USING btree ("authorization_code_id");--> statement-breakpoint
ALTER TABLE "apikey" ADD COLUMN IF NOT EXISTS "access" jsonb;--> statement-breakpoint
ALTER TABLE "server" ALTER COLUMN "agentConfig" SET DEFAULT '{"token":"","interval":60,"retentionDays":30,"thresholds":{"cpu":0,"memory":0}}'::jsonb;--> statement-breakpoint
ALTER TABLE "webServerSettings" ALTER COLUMN "agentConfig" SET DEFAULT '{"token":"","interval":60,"retentionDays":30,"thresholds":{"cpu":0,"memory":0}}'::jsonb;--> statement-breakpoint
ALTER TABLE "preview_deployments" ALTER COLUMN "branch" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "preview_deployments" ALTER COLUMN "pullRequestId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "preview_deployments" ALTER COLUMN "pullRequestNumber" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "preview_deployments" ALTER COLUMN "pullRequestURL" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "preview_deployments" ALTER COLUMN "pullRequestTitle" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "preview_deployments" ALTER COLUMN "pullRequestCommentId" DROP NOT NULL;--> statement-breakpoint
-- Existing applications keep sharing their volumes with previews.
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'application' AND column_name = 'previewIsolatedVolumes') THEN
		ALTER TABLE "application" ADD COLUMN "previewIsolatedVolumes" boolean DEFAULT true NOT NULL;
		UPDATE "application" SET "previewIsolatedVolumes" = false;
	END IF;
END $$;--> statement-breakpoint
ALTER TABLE "preview_deployments" ADD COLUMN IF NOT EXISTS "imageTag" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "preview_deployments_branch_unique" ON "preview_deployments" USING btree ("applicationId","branch") WHERE "preview_deployments"."pullRequestId" is null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "preview_deployments_image_tag_unique" ON "preview_deployments" USING btree ("applicationId","imageTag");--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN IF NOT EXISTS "projectIds" text[];--> statement-breakpoint
DROP INDEX IF EXISTS "auditLog_organizationId_idx";--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'success' NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN IF NOT EXISTS "operation" text;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN IF NOT EXISTS "ip" text;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN IF NOT EXISTS "user_agent" text;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN IF NOT EXISTS "auth_method" text;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN IF NOT EXISTS "auth_client_id" text;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN IF NOT EXISTS "auth_client_name" text;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN IF NOT EXISTS "impersonated_by" text;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN IF NOT EXISTS "changes" jsonb;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auditLog_organizationId_createdAt_idx" ON "audit_log" USING btree ("organization_id","created_at");--> statement-breakpoint
ALTER TYPE "public"."scheduleType" ADD VALUE IF NOT EXISTS 'postgres';--> statement-breakpoint
ALTER TYPE "public"."scheduleType" ADD VALUE IF NOT EXISTS 'mysql';--> statement-breakpoint
ALTER TYPE "public"."scheduleType" ADD VALUE IF NOT EXISTS 'mariadb';--> statement-breakpoint
ALTER TYPE "public"."scheduleType" ADD VALUE IF NOT EXISTS 'mongo';--> statement-breakpoint
ALTER TYPE "public"."scheduleType" ADD VALUE IF NOT EXISTS 'redis';--> statement-breakpoint
ALTER TYPE "public"."scheduleType" ADD VALUE IF NOT EXISTS 'libsql';--> statement-breakpoint
ALTER TABLE "schedule" ADD COLUMN IF NOT EXISTS "postgresId" text;--> statement-breakpoint
ALTER TABLE "schedule" ADD COLUMN IF NOT EXISTS "mysqlId" text;--> statement-breakpoint
ALTER TABLE "schedule" ADD COLUMN IF NOT EXISTS "mariadbId" text;--> statement-breakpoint
ALTER TABLE "schedule" ADD COLUMN IF NOT EXISTS "mongoId" text;--> statement-breakpoint
ALTER TABLE "schedule" ADD COLUMN IF NOT EXISTS "redisId" text;--> statement-breakpoint
ALTER TABLE "schedule" ADD COLUMN IF NOT EXISTS "libsqlId" text;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "schedule" ADD CONSTRAINT "schedule_postgresId_postgres_postgresId_fk" FOREIGN KEY ("postgresId") REFERENCES "public"."postgres"("postgresId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "schedule" ADD CONSTRAINT "schedule_mysqlId_mysql_mysqlId_fk" FOREIGN KEY ("mysqlId") REFERENCES "public"."mysql"("mysqlId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "schedule" ADD CONSTRAINT "schedule_mariadbId_mariadb_mariadbId_fk" FOREIGN KEY ("mariadbId") REFERENCES "public"."mariadb"("mariadbId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "schedule" ADD CONSTRAINT "schedule_mongoId_mongo_mongoId_fk" FOREIGN KEY ("mongoId") REFERENCES "public"."mongo"("mongoId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "schedule" ADD CONSTRAINT "schedule_redisId_redis_redisId_fk" FOREIGN KEY ("redisId") REFERENCES "public"."redis"("redisId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "schedule" ADD CONSTRAINT "schedule_libsqlId_libsql_libsqlId_fk" FOREIGN KEY ("libsqlId") REFERENCES "public"."libsql"("libsqlId") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN IF NOT EXISTS "triggerTags" text[];--> statement-breakpoint
ALTER TABLE "compose" ADD COLUMN IF NOT EXISTS "triggerTags" text[];--> statement-breakpoint
ALTER TYPE "public"."VaultProviderType" ADD VALUE IF NOT EXISTS 'onepassword';--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN IF NOT EXISTS "icon" text;--> statement-breakpoint
-- Upstream also drops columns nothing reads any more. They stay for now, so the
-- previous release still starts after a rollback; only the one without a default
-- would block new accounts.
ALTER TABLE "user" ALTER COLUMN "expirationDate" DROP NOT NULL;
