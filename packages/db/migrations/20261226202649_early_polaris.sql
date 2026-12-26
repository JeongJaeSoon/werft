-- migrate:no-transaction
-- A follow-up may end as the person who asked for it may no longer use the
-- agent. The new list only adds a value, so every row holds. The CHECK is
-- dropped and added again NOT VALID in one statement, so no write lands
-- between, then validated in a statement of its own, so no scan holds a write
-- lock. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" DROP CONSTRAINT IF EXISTS "conversation_follow_ups_end_reason_check", ADD CONSTRAINT "conversation_follow_ups_end_reason_check" CHECK ("conversation_follow_ups"."end_reason" IS NULL OR "conversation_follow_ups"."end_reason" IN ('cancelled_by_person','cancelled_by_agent','arming_turn_unfinished','source_deleted','agent_stopped','no_admin','channel_unreachable','asker_gone','channel_shared','sharing_unconfirmed','conversation_off','budget_refused','provider_refused','waits_for_person','server_down','thread_quiet','restarted')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" VALIDATE CONSTRAINT "conversation_follow_ups_end_reason_check";--> statement-breakpoint
RESET lock_timeout;
