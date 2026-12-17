-- migrate:no-transaction
-- A routine draft's card is redrawn as a task proposal's post is once its
-- proposal expires or is turned on, so the index of cards a redraw may still
-- be owed takes those cards too. Built concurrently, so the outbox's writers
-- never wait on it. Every statement may run again: a failure part way leaves
-- the ones before it committed, and the next run starts from the top.
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_settle_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_settle_idx" ON "slack_outbox" USING btree ("settle_next_at") WHERE "slack_outbox"."kind" IN ('input_notice', 'task_proposal', 'routine_proposal') AND "slack_outbox"."status" = 'sent' AND "slack_outbox"."settle_state" IS DISTINCT FROM 'abandoned' AND ("slack_outbox"."settle_state" IS DISTINCT FROM 'settled' OR "slack_outbox"."settle_uncertain_latest_at" IS NOT NULL);
