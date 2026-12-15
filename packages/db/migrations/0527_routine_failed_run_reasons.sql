-- migrate:no-transaction
-- A failed routine run keeps why it failed, as a skipped one does: its
-- reason may be set on a failed row too, and one an older release ended
-- keeps none. The CHECK only widens, so no row a release wrote fails it. It
-- is dropped and added again NOT VALID in one statement, so no write lands
-- between, then validated in a statement of its own, so no scan holds a
-- write lock. Every statement may run again. The values are the ones every
-- release already reads.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "routine_runs" DROP CONSTRAINT IF EXISTS "routine_runs_reason_check", ADD CONSTRAINT "routine_runs_reason_check" CHECK (("routine_runs"."state" <> 'skipped' OR "routine_runs"."reason" IS NOT NULL) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."state" IN ('skipped', 'failed')) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."reason" IN ('previous_run_open','server_down','failed','agent_stopped','no_agent_admin','place_unreachable','thread_work_stopped','budget_refused','membership_unconfirmed'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "routine_runs" VALIDATE CONSTRAINT "routine_runs_reason_check";--> statement-breakpoint
RESET lock_timeout;
