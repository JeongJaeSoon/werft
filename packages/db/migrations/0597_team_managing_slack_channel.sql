-- migrate:no-transaction
-- The Slack channel a team's agents announce themselves in. A nullable column
-- with no default only touches the catalog, so no row is rewritten and every
-- team starts with none. The CHECK is added NOT VALID and validated in a
-- statement of its own, so no scan holds a write lock. Teams are written
-- rarely, but a write would queue behind the ALTER while it waits on another
-- session's lock, so the wait ends, and the migration is run again: every
-- statement may run again.
-- The previous release names its columns on insert and runs on the migrated
-- database. To go back for good: drop the constraint and the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "member_teams" ADD COLUMN IF NOT EXISTS "managing_slack_channel_id" text;--> statement-breakpoint
ALTER TABLE "member_teams" DROP CONSTRAINT IF EXISTS "member_teams_managing_slack_channel_check", ADD CONSTRAINT "member_teams_managing_slack_channel_check" CHECK ("member_teams"."managing_slack_channel_id" IS NULL OR "member_teams"."managing_slack_channel_id" ~ '^[CG][A-Z0-9]{1,63}$') NOT VALID;--> statement-breakpoint
ALTER TABLE "member_teams" VALIDATE CONSTRAINT "member_teams_managing_slack_channel_check";--> statement-breakpoint
RESET lock_timeout;
