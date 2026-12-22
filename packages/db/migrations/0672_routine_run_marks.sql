-- migrate:no-transaction
-- A look-around routine's run keeps the mark of change each place it watches
-- had, and its skipped or failed runs may say three more reasons. The column
-- is nullable with no default, so no row is rewritten. The CHECK only widens:
-- it is dropped and added again NOT VALID in one statement, so no write lands
-- between, then validated in a statement of its own, so no scan holds a write
-- lock. Every statement may run again. An image before this one never reads
-- or writes the column, and writes none of the new reasons.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "routine_runs" ADD COLUMN IF NOT EXISTS "marks" jsonb;--> statement-breakpoint
ALTER TABLE "routine_runs" DROP CONSTRAINT IF EXISTS "routine_runs_reason_check", ADD CONSTRAINT "routine_runs_reason_check" CHECK (("routine_runs"."state" <> 'skipped' OR "routine_runs"."reason" IS NOT NULL) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."state" IN ('skipped', 'failed')) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."reason" IN ('previous_run_open','server_down','failed','agent_stopped','no_agent_admin','place_unreachable','thread_work_stopped','budget_refused','membership_unconfirmed','unchanged','source_unreadable','awaited_input'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "routine_runs" VALIDATE CONSTRAINT "routine_runs_reason_check";--> statement-breakpoint
RESET lock_timeout;
