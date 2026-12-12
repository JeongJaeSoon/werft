-- migrate:no-transaction
-- A reply in a thread with an open proposal that M1 read as telling the agent
-- to go ahead with it: `start`, on a reply of the took-part grade
-- (`m1_engaged`) alone, as `btw` and `tell` stay on a reply of work going on,
-- and what starting the proposal came to (`start_result`). A proposal
-- withdrawn says why (`withdrawn_reason`): its source deleted, or work opened
-- in its thread. A reason is a withdrawn proposal's alone, but one may have
-- none: those withdrawn before, and those an older image still running
-- withdraws, were all for a deleted source and name no reason. A proposal
-- started by a reply keeps that reply's place in its thread
-- (`start_reply_ts`), not its text, which is read again from Slack when its
-- starter's next press opens the task.
-- New columns are nullable with no default, so no row is rewritten. Each
-- CHECK is dropped and added again NOT VALID in one statement, so no write
-- lands between, then validated in a statement of its own, so no scan holds a
-- write lock. The tables' writers would queue behind each ALTER while it
-- waits on another session's lock, so the wait ends, and the migration is run
-- again: every statement may run again. An older image writes no `start` and
-- no `start_result`.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_judgments" ADD COLUMN IF NOT EXISTS "start_result" text;--> statement-breakpoint
ALTER TABLE "conversation_judgments" DROP CONSTRAINT IF EXISTS "conversation_judgments_task_reply_kind_check", ADD CONSTRAINT "conversation_judgments_task_reply_kind_check" CHECK ("conversation_judgments"."task_reply_kind" IS NULL OR ("conversation_judgments"."task_reply_kind" IN ('btw','tell','start') AND ("conversation_judgments"."task_reply_kind" = 'start') = ("conversation_judgments"."grade" = 'm1_engaged') AND "conversation_judgments"."grade" IN ('m1_to_task', 'm1_engaged') AND "conversation_judgments"."outcome" = 'judged' AND "conversation_judgments"."decision" = 'speak')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_judgments" VALIDATE CONSTRAINT "conversation_judgments_task_reply_kind_check";--> statement-breakpoint
ALTER TABLE "conversation_judgments" DROP CONSTRAINT IF EXISTS "conversation_judgments_start_result_check", ADD CONSTRAINT "conversation_judgments_start_result_check" CHECK ("conversation_judgments"."start_result" IS NULL OR ("conversation_judgments"."start_result" IN ('started','expired','already_started','refused','unavailable') AND "conversation_judgments"."task_reply_kind" IS NOT DISTINCT FROM 'start')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_judgments" VALIDATE CONSTRAINT "conversation_judgments_start_result_check";--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "withdrawn_reason" text;--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_withdrawn_check", ADD CONSTRAINT "task_proposals_withdrawn_check" CHECK ("task_proposals"."withdrawn_reason" IS NULL OR ("task_proposals"."state" = 'withdrawn' AND "task_proposals"."withdrawn_reason" IN ('source_deleted','thread_work'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_withdrawn_check";--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "start_reply_ts" text;--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_start_reply_check", ADD CONSTRAINT "task_proposals_start_reply_check" CHECK ("task_proposals"."start_reply_ts" IS NULL OR ("task_proposals"."state" = 'started' AND "task_proposals"."start_reply_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$')) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_start_reply_check";--> statement-breakpoint
RESET lock_timeout;
