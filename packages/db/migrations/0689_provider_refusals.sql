-- migrate:no-transaction
-- What a provider refuses now: a connection's key (401, model ''), or one
-- model to it (403). A new table, empty until a provider refuses. A routine's
-- skipped run may say one more reason: the CHECK only widens, dropped and
-- added again NOT VALID in one statement, so no write lands between, then
-- validated in a statement of its own, so no scan holds a write lock. Every
-- statement may run again. An image before this one never reads or writes
-- the table, and never writes the new reason.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "provider_refusals" (
	"connection_id" text NOT NULL,
	"model" text NOT NULL,
	"status" integer NOT NULL,
	"first_refused_at" timestamp with time zone NOT NULL,
	"last_refused_at" timestamp with time zone NOT NULL,
	CONSTRAINT "provider_refusals_connection_id_model_pk" PRIMARY KEY("connection_id","model"),
	CONSTRAINT "provider_refusals_status_check" CHECK (("provider_refusals"."status" = 401 AND "provider_refusals"."model" = '') OR ("provider_refusals"."status" = 403 AND "provider_refusals"."model" <> ''))
);--> statement-breakpoint
ALTER TABLE "routine_runs" DROP CONSTRAINT IF EXISTS "routine_runs_reason_check", ADD CONSTRAINT "routine_runs_reason_check" CHECK (("routine_runs"."state" <> 'skipped' OR "routine_runs"."reason" IS NOT NULL) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."state" IN ('skipped', 'failed')) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."reason" IN ('previous_run_open','server_down','failed','agent_stopped','no_agent_admin','place_unreachable','thread_work_stopped','budget_refused','provider_refused','membership_unconfirmed','unchanged','source_unreadable','awaited_input'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "routine_runs" VALIDATE CONSTRAINT "routine_runs_reason_check";--> statement-breakpoint
RESET lock_timeout;
