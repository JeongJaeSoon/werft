-- migrate:no-transaction
-- A routine's skipped run may say three more reasons: sharing_unconfirmed,
-- written from this release on, and budget_zero and provider_refused, which
-- nothing writes yet. The CHECK only widens: it is dropped and added again
-- NOT VALID in one statement, so no write lands between, then validated in a
-- statement of its own, so no scan holds a write lock. Every statement may
-- run again. An image before this one writes none of the new reasons.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "routine_runs" DROP CONSTRAINT IF EXISTS "routine_runs_reason_check", ADD CONSTRAINT "routine_runs_reason_check" CHECK (("routine_runs"."state" <> 'skipped' OR "routine_runs"."reason" IS NOT NULL) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."state" IN ('skipped', 'failed')) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."reason" IN ('agent_stopped','awaited_input','budget_refused','budget_zero','failed','membership_unconfirmed','no_agent_admin','place_unreachable','previous_run_open','provider_refused','server_down','sharing_unconfirmed','source_unreadable','thread_work_stopped','unchanged'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "routine_runs" VALIDATE CONSTRAINT "routine_runs_reason_check";--> statement-breakpoint
RESET lock_timeout;
