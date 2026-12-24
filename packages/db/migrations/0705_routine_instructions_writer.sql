-- migrate:no-transaction
-- A routine keeps who wrote its instructions and what they were then. Null on
-- a routine there already and on one an image before this one writes. A
-- skipped run may say two more reasons. The CHECK only widens: it is dropped
-- and added again NOT VALID in one statement, so no write lands between, then
-- validated in a statement of its own, so no scan holds a write lock. Every
-- statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN IF NOT EXISTS "instructions_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN IF NOT EXISTS "instructions_by_kind" text;--> statement-breakpoint
ALTER TABLE "routine_runs" DROP CONSTRAINT IF EXISTS "routine_runs_reason_check", ADD CONSTRAINT "routine_runs_reason_check" CHECK (("routine_runs"."state" <> 'skipped' OR "routine_runs"."reason" IS NOT NULL) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."state" IN ('skipped', 'failed')) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."reason" IN ('agent_stopped','awaited_input','budget_refused','budget_zero','channel_shared','failed','guest_instructions','membership_unconfirmed','no_agent_admin','place_unreachable','previous_run_open','provider_refused','server_down','sharing_unconfirmed','source_unreadable','thread_work_stopped','unchanged','writer_unconfirmed'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "routine_runs" VALIDATE CONSTRAINT "routine_runs_reason_check";--> statement-breakpoint
RESET lock_timeout;
