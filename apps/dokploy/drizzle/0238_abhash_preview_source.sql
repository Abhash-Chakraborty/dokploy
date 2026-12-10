-- Where each preview was taken from: domain, container or host-port.
-- Safe to run again.
ALTER TABLE "abhash_deployment_preview" ADD COLUMN IF NOT EXISTS "source" text;
