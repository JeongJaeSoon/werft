-- migrate:no-transaction
-- An agent's budget alerts: one row per account month and line (80, 100),
-- written by the reserve that reached it, and the `budget_notice` outbox
-- kind that tells the agent's home channel. The table is new and empty, so
-- its constraints go on with it. The outbox CHECK only widens, so no row a
-- release wrote fails it: it is dropped and added again NOT VALID in one
-- statement, so no write lands between, then validated in a statement of
-- its own, so no scan holds a write lock. Every statement may run again.
-- An older image claims only the kinds it knows and never reads the table.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_budget_alerts" (
	"account_id" uuid NOT NULL,
	"line" integer NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_budget_alerts_account_id_line_pk" PRIMARY KEY("account_id","line"),
	CONSTRAINT "agent_budget_alerts_line_check" CHECK ("agent_budget_alerts"."line" IN (80, 100)),
	CONSTRAINT "agent_budget_alerts_account_id_budget_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."budget_accounts"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "agent_budget_alerts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action
);--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'budget_notice')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
RESET lock_timeout;
