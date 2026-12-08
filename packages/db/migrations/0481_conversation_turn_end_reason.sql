-- migrate:no-transaction
-- Why a conversation turn ended with no decision, and the engine's own word
-- for it. conversation_turns gains two nullable columns with no default, so
-- no row is rewritten and every row from before reads null (not known). The
-- check is dropped and added again NOT VALID in one statement, so no write
-- lands between, then validated in a statement of its own, so no scan holds
-- a write lock. The table's writers would queue behind each ALTER while it
-- waits on another session's lock, so the wait ends, and the migration is
-- run again: every statement may run again. An older image neither reads nor
-- writes the columns.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN IF NOT EXISTS "end_reason" text;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN IF NOT EXISTS "end_detail" text;--> statement-breakpoint
ALTER TABLE "conversation_turns" DROP CONSTRAINT IF EXISTS "conversation_turns_end_reason_check", ADD CONSTRAINT "conversation_turns_end_reason_check" CHECK (("conversation_turns"."end_reason" IS NULL OR ("conversation_turns"."state" = 'no_decision' AND "conversation_turns"."end_reason" IN ('completed_no_decision','engine_failed','runtime_failed','model_call_limit','tool_call_limit','time_limit','interrupted','not_taken','stale','lease_expired','emergency_stopped','rollout_lowered','dm_turned_off','not_queued','budget','concurrency','gave_up_after_retries'))) AND ("conversation_turns"."end_detail" IS NULL OR ("conversation_turns"."end_reason" IS NOT NULL AND "conversation_turns"."end_detail" ~ '^[a-z0-9_]{1,64}$'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turns" VALIDATE CONSTRAINT "conversation_turns_end_reason_check";--> statement-breakpoint
RESET lock_timeout;
