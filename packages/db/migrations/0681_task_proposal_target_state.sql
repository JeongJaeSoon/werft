-- migrate:no-transaction
-- A look-around proposal keeps its issue or pull request's state as the
-- server read it when proposed (`target_state`, open or closed), and when its
-- routine's run last read it again (`target_checked_at`). One found gone, or
-- closed since it was proposed, is withdrawn as `target_gone` or
-- `target_closed`. Both columns are nullable with no default, so no row is
-- rewritten. Each CHECK is added NOT VALID (the withdrawn one dropped and
-- added again in one statement) and validated in a statement of its own, so
-- no scan holds a write lock. The table's writers would queue behind each
-- ALTER while it waits on another session's lock, so the wait ends, and the
-- migration is run again: every statement may run again. An older image
-- writes neither column nor reason.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "target_state" text;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "target_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_target_state_check", ADD CONSTRAINT "task_proposals_target_state_check" CHECK ("task_proposals"."target_state" IS NULL OR ("task_proposals"."source_kind" = 'look_around' AND "task_proposals"."target_state" IN ('open','closed'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_target_state_check";--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_withdrawn_check", ADD CONSTRAINT "task_proposals_withdrawn_check" CHECK ("task_proposals"."withdrawn_reason" IS NULL OR ("task_proposals"."state" = 'withdrawn' AND "task_proposals"."withdrawn_reason" IN ('source_deleted','thread_work','target_gone','target_closed'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_withdrawn_check";--> statement-breakpoint
RESET lock_timeout;
