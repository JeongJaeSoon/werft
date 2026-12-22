-- migrate:no-transaction
-- A look-around proposal started from a card in its run's list keeps the
-- post its task works under (`start_post_ts`), put up on its starter's press,
-- so a press again finds the same post. A conversation's proposal has none.
-- A look-around proposal's card is redrawn as a conversation's post is once
-- its task opened, so the index of cards a redraw may still be owed takes
-- those cards too, built concurrently so the outbox's writers never wait on
-- it. The column is nullable with no default, so no row is rewritten. The
-- CHECK is dropped and added again NOT VALID in one statement, then validated
-- in a statement of its own, so no scan holds a write lock. The table's
-- writers would queue behind each ALTER while it waits on another session's
-- lock, so the wait ends, and the migration is run again: every statement may
-- run again. An older image writes no `start_post_ts`.
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_settle_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_settle_idx" ON "slack_outbox" USING btree ("settle_next_at") WHERE "slack_outbox"."kind" IN ('input_notice', 'task_proposal', 'look_around_proposal') AND "slack_outbox"."status" = 'sent' AND "slack_outbox"."settle_state" IS DISTINCT FROM 'abandoned' AND ("slack_outbox"."settle_state" IS DISTINCT FROM 'settled' OR "slack_outbox"."settle_uncertain_latest_at" IS NOT NULL);--> statement-breakpoint
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "start_post_ts" text;--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_start_post_check", ADD CONSTRAINT "task_proposals_start_post_check" CHECK ("task_proposals"."start_post_ts" IS NULL OR ("task_proposals"."source_kind" = 'look_around' AND "task_proposals"."start_post_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$')) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_start_post_check";--> statement-breakpoint
RESET lock_timeout;
