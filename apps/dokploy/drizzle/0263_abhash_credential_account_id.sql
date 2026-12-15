-- Members added with a password got a random accountId, and Better Auth signs in only with a credential account whose accountId is the user's id. Safe to run again.
UPDATE "account" SET "account_id" = "user_id" WHERE "provider_id" = 'credential' AND "account_id" <> "user_id";
