-- migrate:no-transaction
-- A look-around run's post and its proposals' cards: the `look_around_post`
-- and `look_around_proposal` outbox kinds, each proposal's `importance` as its
-- run judged it, and the post the task of a card in a run's list works under
-- (`start_post_ts`), one press at a time putting it up
-- (`start_post_claimed_at`). Such a card is redrawn as a conversation's post
-- is once its task opened, so the index of cards a redraw may still be owed
-- takes it.
-- A proposal keeps its issue or pull request's state as the server read it
-- when proposed (`target_state`), and when a later run read it again
-- (`target_checked_at`). One found gone, or closed since, is withdrawn as
-- `target_gone` or `target_closed`. A look-around routine whose people let
-- three runs in a row go by pauses itself as `ignored`; a turn back on stamps
-- `resumed_at`, where the count starts again. A proposal whose [Start] was
-- pressed (`pressed_at`) was not let go by, whatever held the press.
-- Every new column is nullable with no default, so no row is rewritten. Each
-- CHECK is added NOT VALID, dropped first in the same statement so no write
-- lands between, then validated in a statement of its own, so no scan holds a
-- write lock. The index is built concurrently. A table's writers would queue
-- behind an ALTER while it waits on another session's lock, so the wait ends,
-- and the migration is run again: every statement may run again. An older
-- image writes none of these, and leaves a row of either new kind pending.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'routine_proposal', 'channel_introduction', 'publish_notice', 'channel_scope_notice', 'agent_admin_dm', 'listen_change', 'publish_dm', 'look_around_post', 'look_around_proposal')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "importance" text;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "start_post_ts" text;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "start_post_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "target_state" text;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "target_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "pressed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_importance_check", ADD CONSTRAINT "task_proposals_importance_check" CHECK ("task_proposals"."importance" IS NULL OR ("task_proposals"."source_kind" = 'look_around' AND "task_proposals"."importance" IN ('high','medium','low'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_importance_check";--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_start_post_check", ADD CONSTRAINT "task_proposals_start_post_check" CHECK ("task_proposals"."start_post_ts" IS NULL OR ("task_proposals"."source_kind" = 'look_around' AND "task_proposals"."start_post_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$')) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_start_post_check";--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_target_state_check", ADD CONSTRAINT "task_proposals_target_state_check" CHECK ("task_proposals"."target_state" IS NULL OR ("task_proposals"."source_kind" = 'look_around' AND "task_proposals"."target_state" IN ('open','closed'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_target_state_check";--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_withdrawn_check", ADD CONSTRAINT "task_proposals_withdrawn_check" CHECK ("task_proposals"."withdrawn_reason" IS NULL OR ("task_proposals"."state" = 'withdrawn' AND "task_proposals"."withdrawn_reason" IN ('source_deleted','thread_work','target_gone','target_closed'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_withdrawn_check";--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN IF NOT EXISTS "resumed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routines" DROP CONSTRAINT IF EXISTS "routines_state_check", ADD CONSTRAINT "routines_state_check" CHECK ("routines"."state" IN ('on','paused','ended','deleted') AND ("routines"."state" = 'paused') = ("routines"."paused_reason" IS NOT NULL) AND ("routines"."paused_reason" IS NULL OR "routines"."paused_reason" IN ('person','misses','ignored')) AND ("routines"."paused_reason" IS DISTINCT FROM 'ignored' OR "routines"."kind" = 'look_around') AND ("routines"."state" = 'deleted') = ("routines"."deleted_at" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "routines" VALIDATE CONSTRAINT "routines_state_check";--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_settle_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_settle_idx" ON "slack_outbox" USING btree ("settle_next_at") WHERE "slack_outbox"."kind" IN ('input_notice', 'task_proposal', 'routine_proposal', 'channel_introduction', 'look_around_proposal') AND "slack_outbox"."status" = 'sent' AND "slack_outbox"."settle_state" IS DISTINCT FROM 'abandoned' AND ("slack_outbox"."settle_state" IS DISTINCT FROM 'settled' OR "slack_outbox"."settle_uncertain_latest_at" IS NOT NULL);
