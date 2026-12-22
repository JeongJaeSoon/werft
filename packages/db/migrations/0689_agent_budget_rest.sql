-- migrate:no-transaction
-- An agent's monthly budget counts calls no provider bills at the model's
-- list price, so a reservation of one may hold a cost and the account keeps
-- that part apart. A constant default rewrites no row. The two CHECKs only
-- widen: each is dropped and added again NOT VALID in one statement, so no
-- write lands between, then validated in a statement of its own, so no scan
-- holds a write lock. Every statement may run again. An image before this one
-- leaves the new column at what it holds, still writes 0 for a call no one
-- bills, and writes none of the new reasons.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "budget_accounts" ADD COLUMN IF NOT EXISTS "spent_converted_usd" numeric(14, 6) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "budget_reservations" DROP CONSTRAINT IF EXISTS "budget_reservations_unmetered_check";--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" DROP CONSTRAINT IF EXISTS "conversation_turn_permits_refused_by_check", ADD CONSTRAINT "conversation_turn_permits_refused_by_check" CHECK ("conversation_turn_permits"."refused_by" IN ('budget','unknown_price_tokens','budget_zero')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" VALIDATE CONSTRAINT "conversation_turn_permits_refused_by_check";--> statement-breakpoint
ALTER TABLE "routine_runs" DROP CONSTRAINT IF EXISTS "routine_runs_reason_check", ADD CONSTRAINT "routine_runs_reason_check" CHECK (("routine_runs"."state" <> 'skipped' OR "routine_runs"."reason" IS NOT NULL) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."state" IN ('skipped', 'failed')) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."reason" IN ('previous_run_open','server_down','failed','agent_stopped','no_agent_admin','place_unreachable','thread_work_stopped','budget_refused','budget_zero','membership_unconfirmed','unchanged','source_unreadable','awaited_input'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "routine_runs" VALIDATE CONSTRAINT "routine_runs_reason_check";--> statement-breakpoint
RESET lock_timeout;
