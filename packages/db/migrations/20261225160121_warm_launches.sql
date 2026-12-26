-- migrate:no-transaction
-- A warm launch: a worker started before any session is given to it. It is a
-- launch row with no session and generation 0, which no session's launch ever
-- has (a session's generations start at 1). `executions.session_id` stops
-- being NOT NULL for it; `worker_launches` gains the mark and when its worker
-- first polled. `sessions` gains the attempt whose worker last ran on another
-- volume than the session's own, a warm launch's, null for every row already
-- there. Every added column is nullable or has a constant default, so
-- only the catalog changes and no row is rewritten; every row already there
-- is not warm.
-- Both CHECKs are added NOT VALID and validated in statements of their own, so
-- no scan holds a write lock. The wait for the ALTER's lock ends at the
-- lock_timeout and the migration is run again: every statement may run again.
-- worker_launches keeps launches with no session and a generation past 0 (an
-- ordinary launch from before launches were pinned to a session): only a
-- negative generation, a session's launch at generation 0 and a warm launch
-- with a generation and no session are refused.
-- The previous release names its columns on insert and runs on the migrated
-- database. To go back for good: drop both constraints, the three columns, and
-- set executions.session_id NOT NULL again once no warm launch is left.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "executions" ALTER COLUMN "session_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "worker_launches" ADD COLUMN IF NOT EXISTS "warm" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "worker_launches" ADD COLUMN IF NOT EXISTS "warm_first_polled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "workspace_away_attempt_id" text;--> statement-breakpoint
ALTER TABLE "executions" DROP CONSTRAINT IF EXISTS "executions_session_generation_check", ADD CONSTRAINT "executions_session_generation_check" CHECK (("executions"."session_id" IS NULL) = ("executions"."generation" = 0)) NOT VALID;--> statement-breakpoint
ALTER TABLE "executions" VALIDATE CONSTRAINT "executions_session_generation_check";--> statement-breakpoint
ALTER TABLE "worker_launches" DROP CONSTRAINT IF EXISTS "worker_launches_warm_generation_check", ADD CONSTRAINT "worker_launches_warm_generation_check" CHECK ("worker_launches"."generation" >= 0 AND (("worker_launches"."session_id" IS NOT NULL AND "worker_launches"."generation" > 0) OR ("worker_launches"."session_id" IS NULL AND (("worker_launches"."generation" = 0) = "worker_launches"."warm")))) NOT VALID;--> statement-breakpoint
ALTER TABLE "worker_launches" VALIDATE CONSTRAINT "worker_launches_warm_generation_check";--> statement-breakpoint
RESET lock_timeout;
