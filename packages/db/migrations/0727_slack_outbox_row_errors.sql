-- migrate:no-transaction
-- When working on an outbox row first threw, of the times in a row. A nullable
-- column with no default rewrites no row, and an image before this one never
-- reads it. The ALTER would queue writers of the table behind it while it waits
-- on another session's lock, so the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "slack_outbox" ADD COLUMN IF NOT EXISTS "row_error_since" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
-- An index of the outbox rows working on which threw, read by every claim and
-- every metrics scrape without a scan of the whole outbox. It is built
-- CONCURRENTLY so no write to slack_outbox waits on it, dropped first, as a
-- build that failed leaves an invalid index a second run would keep. Every
-- statement may run again.
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_row_error_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_row_error_idx" ON "slack_outbox" USING btree ("status") WHERE "slack_outbox"."error_code" = 'row_error';
