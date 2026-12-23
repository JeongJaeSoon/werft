-- migrate:no-transaction
-- An agent's monthly budget counts calls no provider bills at the model's
-- list price, so a reservation of one may hold a cost and the account keeps
-- that part apart. The lines of a budget an account's month reached (80, 100)
-- are kept in `agent_budget_alerts`, new and empty, and told in the agent's
-- home channel by the `budget_notice` outbox kind.
-- A turn's permit keeps what was left of the budget beside the cost that went
-- past it; null in the rows before, and in those an older image writes.
-- A constant default rewrites no row. The CHECKs of tables with rows only
-- widen: each is dropped and added again NOT VALID in one statement, so no
-- write lands between, then validated in a statement of its own, so no scan
-- holds a write lock. Every statement may run again. An image before this one
-- leaves the new column at what it holds, still writes 0 for a call no one
-- bills, writes none of the new reasons, never reads the new table and leaves
-- a row of the new kind pending.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "budget_accounts" ADD COLUMN IF NOT EXISTS "spent_converted_usd" numeric(14, 6) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" ADD COLUMN IF NOT EXISTS "refused_budget_left_usd" numeric(14, 6);--> statement-breakpoint
ALTER TABLE "budget_reservations" DROP CONSTRAINT IF EXISTS "budget_reservations_unmetered_check";--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" DROP CONSTRAINT IF EXISTS "conversation_turn_permits_refused_by_check", ADD CONSTRAINT "conversation_turn_permits_refused_by_check" CHECK ("conversation_turn_permits"."refused_by" IN ('budget','unknown_price_tokens','budget_zero')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" VALIDATE CONSTRAINT "conversation_turn_permits_refused_by_check";--> statement-breakpoint
ALTER TABLE "routine_runs" DROP CONSTRAINT IF EXISTS "routine_runs_reason_check", ADD CONSTRAINT "routine_runs_reason_check" CHECK (("routine_runs"."state" <> 'skipped' OR "routine_runs"."reason" IS NOT NULL) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."state" IN ('skipped', 'failed')) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."reason" IN ('previous_run_open','server_down','failed','agent_stopped','no_agent_admin','place_unreachable','thread_work_stopped','budget_refused','budget_zero','membership_unconfirmed','unchanged','source_unreadable','awaited_input'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "routine_runs" VALIDATE CONSTRAINT "routine_runs_reason_check";--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_budget_alerts" (
	"account_id" uuid NOT NULL,
	"line" integer NOT NULL,
	"workspace_id" uuid NOT NULL,
	"limit_usd" numeric(14, 6) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_budget_alerts_account_id_line_pk" PRIMARY KEY("account_id","line"),
	CONSTRAINT "agent_budget_alerts_value_check" CHECK ("agent_budget_alerts"."line" IN (80, 100) AND "agent_budget_alerts"."limit_usd" > 0),
	CONSTRAINT "agent_budget_alerts_account_id_budget_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."budget_accounts"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "agent_budget_alerts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action
);--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'routine_proposal', 'channel_introduction', 'publish_notice', 'channel_scope_notice', 'agent_admin_dm', 'listen_change', 'publish_dm', 'look_around_post', 'look_around_proposal', 'budget_notice')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
RESET lock_timeout;
