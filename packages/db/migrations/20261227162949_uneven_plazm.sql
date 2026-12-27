-- migrate:no-transaction
-- The lines telling a thread that a request starts late, read on every pass to
-- take down those that are over: few, among every row ever posted.
--
-- slack_outbox is written on every post, so the index is built CONCURRENTLY,
-- and a build waiting on another session's lock gives up and the migration is
-- run again. Every statement may run again: a build cut short leaves an
-- invalid index, which the DROP removes before the next try. A control host
-- from before the index never reads it.
SET lock_timeout = '30s';--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_start_late_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "slack_outbox_start_late_idx" ON "slack_outbox" USING btree ("seq") WHERE "slack_outbox"."kind" = 'progress' AND starts_with("slack_outbox"."progress_key", 'start_late:');--> statement-breakpoint
RESET lock_timeout;
