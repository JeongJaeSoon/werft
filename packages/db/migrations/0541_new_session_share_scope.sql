-- Who sees the next session a person opens in the console, as they last
-- chose it there, one value per workspace membership. NULL until they first
-- choose, which reads as 'workspace', the default before this column. No row
-- is written here.
--
-- Every signed-in request reads memberships, and readers would queue behind
-- the ALTER while it waits, so the wait ends and the migration is run again.
-- The previous release reads no new column and runs on the migrated
-- database. To go back for good: drop the constraint and the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "new_session_share_scope" text;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_new_session_share_scope_check" CHECK ("memberships"."new_session_share_scope" IN ('private', 'workspace'));--> statement-breakpoint
RESET lock_timeout;
