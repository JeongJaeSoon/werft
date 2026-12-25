-- migrate:no-transaction
-- An index of the outbox rows working on which threw, read by every claim and
-- every metrics scrape without a scan of the whole outbox. It is built
-- CONCURRENTLY so no write to slack_outbox waits on it, dropped first, as a
-- build that failed leaves an invalid index a second run would keep. Both
-- statements may run again.
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_row_error_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_row_error_idx" ON "slack_outbox" USING btree ("status") WHERE "slack_outbox"."error_code" = 'row_error';
