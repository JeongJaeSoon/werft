-- migrate:no-transaction
-- A sent notice is changed or taken down once its thing ends, so the index of
-- posts a redraw may still be owed takes it. Built concurrently, and every
-- statement may run again. The late-start index served a query that is gone.
SET lock_timeout = '30s';--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_start_late_idx";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_settle_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_settle_idx" ON "slack_outbox" USING btree ("settle_next_at") WHERE ("slack_outbox"."kind" IN ('input_notice', 'task_proposal', 'routine_proposal', 'channel_introduction', 'look_around_proposal') OR "slack_outbox"."body" ->> 'wait_id' IS NOT NULL OR "slack_outbox"."body" ->> 'called' IS NOT NULL OR ("slack_outbox"."body" ? 'tells' AND "slack_outbox"."progress_key" IS NULL AND "slack_outbox"."kind" <> 'reply' AND ("slack_outbox"."kind" <> 'notice' OR "slack_outbox"."body" ? 'by_dm'))) AND "slack_outbox"."status" = 'sent' AND "slack_outbox"."settle_state" IS DISTINCT FROM 'abandoned' AND ("slack_outbox"."settle_state" IS DISTINCT FROM 'settled' OR "slack_outbox"."settle_uncertain_latest_at" IS NOT NULL);--> statement-breakpoint
RESET lock_timeout;
