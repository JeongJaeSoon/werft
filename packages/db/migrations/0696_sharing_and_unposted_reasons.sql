-- migrate:no-transaction
-- Why something ended may be one reason more, in three places: a follow-up and
-- a routine's skipped run for a channel shared with another organization
-- (channel_shared), a follow-up also where Slack would not say
-- (sharing_unconfirmed) or the model provider refused the agent's connection
-- (provider_refused), and a look-around's proposal Slack did not take
-- (unposted). Each CHECK only widens: it is dropped and added again NOT VALID
-- in one statement, so no write lands between, then validated in a statement
-- of its own, so no scan holds a write lock. Every statement may run again.
-- An image before this one writes none of the new reasons.
-- And a turn's permit says whether a tool of it read what only an internal
-- channel's turn is given (read_internal): a constant default, so no rewrite.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" ADD COLUMN IF NOT EXISTS "read_internal" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" DROP CONSTRAINT IF EXISTS "conversation_follow_ups_end_reason_check", ADD CONSTRAINT "conversation_follow_ups_end_reason_check" CHECK ("conversation_follow_ups"."end_reason" IS NULL OR "conversation_follow_ups"."end_reason" IN ('cancelled_by_person','cancelled_by_agent','arming_turn_unfinished','source_deleted','agent_stopped','no_admin','channel_unreachable','channel_shared','sharing_unconfirmed','conversation_off','budget_refused','provider_refused','waits_for_person','server_down','thread_quiet')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" VALIDATE CONSTRAINT "conversation_follow_ups_end_reason_check";--> statement-breakpoint
ALTER TABLE "routine_runs" DROP CONSTRAINT IF EXISTS "routine_runs_reason_check", ADD CONSTRAINT "routine_runs_reason_check" CHECK (("routine_runs"."state" <> 'skipped' OR "routine_runs"."reason" IS NOT NULL) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."state" IN ('skipped', 'failed')) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."reason" IN ('agent_stopped','awaited_input','budget_refused','budget_zero','channel_shared','failed','membership_unconfirmed','no_agent_admin','place_unreachable','previous_run_open','provider_refused','server_down','sharing_unconfirmed','source_unreadable','thread_work_stopped','unchanged'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "routine_runs" VALIDATE CONSTRAINT "routine_runs_reason_check";--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_withdrawn_check", ADD CONSTRAINT "task_proposals_withdrawn_check" CHECK ("task_proposals"."withdrawn_reason" IS NULL OR ("task_proposals"."state" = 'withdrawn' AND "task_proposals"."withdrawn_reason" IN ('source_deleted','thread_work','target_gone','target_closed','unposted'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_withdrawn_check";--> statement-breakpoint
RESET lock_timeout;
