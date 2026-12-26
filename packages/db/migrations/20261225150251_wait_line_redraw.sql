-- migrate:no-transaction
-- The line telling a thread what its agent waits for is redrawn once the wait
-- is over, so the index of cards a redraw may still be owed takes it. Built
-- concurrently, and every statement may run again.
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_settle_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_settle_idx" ON "slack_outbox" USING btree ("settle_next_at") WHERE ("slack_outbox"."kind" IN ('input_notice', 'task_proposal', 'routine_proposal', 'channel_introduction', 'look_around_proposal') OR "slack_outbox"."body" ->> 'wait_id' IS NOT NULL) AND "slack_outbox"."status" = 'sent' AND "slack_outbox"."settle_state" IS DISTINCT FROM 'abandoned' AND ("slack_outbox"."settle_state" IS DISTINCT FROM 'settled' OR "slack_outbox"."settle_uncertain_latest_at" IS NOT NULL);
