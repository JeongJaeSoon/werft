-- The most days a sign-in and each kind of API key may live, for the whole
-- installation. NULL is no maximum; the key that calls the admin API on no
-- person's behalf always has one. The one row takes the defaults: 90 days for
-- a sign-in, 365 for a member's, an agent's and an operator's key.
--
-- No api_keys or web_sessions row is written here. A key's maximum is put on
-- keys issued from now on. A sign-in is judged from when it was made, so one
-- older than 90 days signs in again on its next request.
--
-- Every password sign-in holds the row for a moment, and writers would queue
-- behind the ALTER while it waits, so the wait ends and the migration is run
-- again. The previous release reads none of these columns and runs on the
-- migrated database. To go back for good: drop the constraint and the five
-- columns.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "login_settings" ADD COLUMN "web_session_max_days" integer DEFAULT 90;--> statement-breakpoint
ALTER TABLE "login_settings" ADD COLUMN "personal_key_max_days" integer DEFAULT 365;--> statement-breakpoint
ALTER TABLE "login_settings" ADD COLUMN "agent_key_max_days" integer DEFAULT 365;--> statement-breakpoint
ALTER TABLE "login_settings" ADD COLUMN "operator_key_max_days" integer DEFAULT 365;--> statement-breakpoint
ALTER TABLE "login_settings" ADD COLUMN "org_admin_key_max_days" integer DEFAULT 90 NOT NULL;--> statement-breakpoint
ALTER TABLE "login_settings" ADD CONSTRAINT "login_settings_lifetime_days_check" CHECK ("login_settings"."web_session_max_days" BETWEEN 1 AND 365 AND "login_settings"."personal_key_max_days" BETWEEN 1 AND 365 AND "login_settings"."agent_key_max_days" BETWEEN 1 AND 365 AND "login_settings"."operator_key_max_days" BETWEEN 1 AND 365 AND "login_settings"."org_admin_key_max_days" BETWEEN 1 AND 365);--> statement-breakpoint
RESET lock_timeout;
