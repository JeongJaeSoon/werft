-- migrate:no-transaction
-- A reply in a thread with an open proposal that M1 read as telling the agent
-- to go ahead with it: `start`, on a reply of the took-part grade
-- (`m1_engaged`) alone, as `btw` and `tell` stay on a reply of work going on,
-- and what starting the proposal came to (`start_result`). A proposal
-- withdrawn says why (`withdrawn_reason`): its source deleted, or work opened
-- in its thread; the ones withdrawn before were all for a deleted source. A
-- reason is a withdrawn proposal's alone, but one may have none: an older
-- image still running withdraws only for a deleted source, and names no
-- reason.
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
UPDATE "task_proposals" SET "withdrawn_reason" = 'source_deleted' WHERE "state" = 'withdrawn' AND "withdrawn_reason" IS NULL;--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_withdrawn_check", ADD CONSTRAINT "task_proposals_withdrawn_check" CHECK ("task_proposals"."withdrawn_reason" IS NULL OR ("task_proposals"."state" = 'withdrawn' AND "task_proposals"."withdrawn_reason" IN ('source_deleted','thread_work'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_withdrawn_check";--> statement-breakpoint
RESET lock_timeout;
