-- Reserved servers are left out of what organization-wide grants give. Safe to run again.
ALTER TABLE "server" ADD COLUMN IF NOT EXISTS "reserved" boolean DEFAULT false NOT NULL;
