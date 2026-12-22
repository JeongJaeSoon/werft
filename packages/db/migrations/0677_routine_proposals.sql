-- migrate:no-transaction
-- The `propose_routine` decision of a person's turn in a Slack channel: the
-- routine it read (`routine_draft`, kept with that decision always and with no
-- other), what became of it (`task_effect`), the `routine_proposals` table its
-- draft card opens, and the `routine_proposal` outbox kind the card goes out
-- as. The column is new, nullable and has no default, so adding it rewrites
-- nothing. The CHECKs only widen, or hold of every row already written (no
-- row has the column or the decision yet), so no row a release wrote fails
-- them. Each is dropped and added again NOT VALID in one statement, so no write
-- lands between, then validated in a statement of its own, so no scan holds a
-- write lock. The tables' writers would queue behind each ALTER while it waits
-- on another session's lock, so the wait ends, and the migration is run again:
-- every statement may run again. An older image writes neither the decision
-- nor the kind, and its sender does not know the kind: go back to one only
-- with no `routine_proposal` row left unsent.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN IF NOT EXISTS "routine_draft" jsonb;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "routine_proposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"topic_id" uuid NOT NULL,
	"turn_id" uuid NOT NULL,
	"installation_id" uuid NOT NULL,
	"channel_id" text NOT NULL,
	"thread_ts" text,
	"draft" jsonb NOT NULL,
	"state" text NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"started_by_user_id" uuid,
	"started_at" timestamp with time zone,
	"routine_id" uuid,
	CONSTRAINT "routine_proposals_turn_uniq" UNIQUE("turn_id"),
	CONSTRAINT "routine_proposals_value_check" CHECK ("routine_proposals"."channel_id" ~ '^[A-Za-z0-9_-]{1,64}$' AND ("routine_proposals"."thread_ts" IS NULL OR "routine_proposals"."thread_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$') AND "routine_proposals"."expires_at" > "routine_proposals"."opened_at"),
	CONSTRAINT "routine_proposals_state_check" CHECK (CASE "routine_proposals"."state"
        WHEN 'started' THEN "routine_proposals"."started_by_user_id" IS NOT NULL AND "routine_proposals"."started_at" IS NOT NULL AND "routine_proposals"."routine_id" IS NOT NULL
        WHEN 'open' THEN "routine_proposals"."started_by_user_id" IS NULL AND "routine_proposals"."started_at" IS NULL AND "routine_proposals"."routine_id" IS NULL
        WHEN 'expired' THEN "routine_proposals"."started_by_user_id" IS NULL AND "routine_proposals"."started_at" IS NULL AND "routine_proposals"."routine_id" IS NULL
        ELSE false
      END)
);--> statement-breakpoint
ALTER TABLE "routine_proposals" DROP CONSTRAINT IF EXISTS "routine_proposals_agent_fk", ADD CONSTRAINT "routine_proposals_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_proposals" DROP CONSTRAINT IF EXISTS "routine_proposals_conversation_fk", ADD CONSTRAINT "routine_proposals_conversation_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_proposals" DROP CONSTRAINT IF EXISTS "routine_proposals_topic_fk", ADD CONSTRAINT "routine_proposals_topic_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."conversation_topics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_proposals" DROP CONSTRAINT IF EXISTS "routine_proposals_turn_fk", ADD CONSTRAINT "routine_proposals_turn_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."conversation_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_proposals" DROP CONSTRAINT IF EXISTS "routine_proposals_installation_fk", ADD CONSTRAINT "routine_proposals_installation_fk" FOREIGN KEY ("workspace_id","installation_id") REFERENCES "public"."slack_installations"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_proposals" DROP CONSTRAINT IF EXISTS "routine_proposals_routine_fk", ADD CONSTRAINT "routine_proposals_routine_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."routines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "routine_proposals_topic_idx" ON "routine_proposals" USING btree ("topic_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "routine_proposals_open_expiry_idx" ON "routine_proposals" USING btree ("expires_at") WHERE "routine_proposals"."state" = 'open';--> statement-breakpoint
ALTER TABLE "conversation_turns" DROP CONSTRAINT IF EXISTS "conversation_turns_routine_check", ADD CONSTRAINT "conversation_turns_routine_check" CHECK (("conversation_turns"."routine_draft" IS NOT NULL) = ("conversation_turns"."decision" IS NOT DISTINCT FROM 'propose_routine')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turns" VALIDATE CONSTRAINT "conversation_turns_routine_check";--> statement-breakpoint
ALTER TABLE "conversation_turns" DROP CONSTRAINT IF EXISTS "conversation_turns_decision_check", ADD CONSTRAINT "conversation_turns_decision_check" CHECK ("conversation_turns"."decision" IN ('reply','route_to_task','spawn_task','no_reply','propose_task','propose_routine','introduce')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turns" VALIDATE CONSTRAINT "conversation_turns_decision_check";--> statement-breakpoint
ALTER TABLE "conversation_turns" DROP CONSTRAINT IF EXISTS "conversation_turns_task_check", ADD CONSTRAINT "conversation_turns_task_check" CHECK (("conversation_turns"."task_draft" IS NULL OR "conversation_turns"."decision" IS NOT DISTINCT FROM 'spawn_task' OR "conversation_turns"."decision" IS NOT DISTINCT FROM 'propose_task') AND ("conversation_turns"."routed_session_id" IS NULL OR "conversation_turns"."decision" IS NOT DISTINCT FROM 'route_to_task') AND ("conversation_turns"."task_effect" IS NULL OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'spawn_task' AND "conversation_turns"."task_effect" IN ('opened','refused','failed','voided')) OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'route_to_task' AND "conversation_turns"."task_effect" IN ('routed','refused','failed','voided') AND ("conversation_turns"."task_effect" <> 'routed' OR "conversation_turns"."routed_session_id" IS NOT NULL)) OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'propose_task' AND "conversation_turns"."task_effect" IN ('proposed','open_proposal','open_work','expired_without_new_signal','rollout_not_on','no_thread')) OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'propose_routine' AND "conversation_turns"."task_effect" IN ('proposed','no_run_left','no_thread')))) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turns" VALIDATE CONSTRAINT "conversation_turns_task_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'routine_proposal', 'channel_introduction', 'publish_notice', 'channel_scope_notice', 'agent_admin_dm')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_conversation_reply_check", ADD CONSTRAINT "slack_outbox_conversation_reply_check" CHECK (("slack_outbox"."kind" IN ('conversation_reply', 'task_proposal', 'routine_proposal', 'channel_introduction')) = ("slack_outbox"."conversation_turn_id" IS NOT NULL) AND ("slack_outbox"."kind" NOT IN ('conversation_reply', 'task_proposal', 'routine_proposal') OR ("slack_outbox"."session_id" IS NULL AND "slack_outbox"."session_link_id" IS NULL AND "slack_outbox"."thread_ts" <> '')) AND ("slack_outbox"."kind" <> 'channel_introduction' OR ("slack_outbox"."session_id" IS NULL AND "slack_outbox"."session_link_id" IS NULL AND "slack_outbox"."thread_ts" = ''))) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_conversation_reply_check";--> statement-breakpoint
RESET lock_timeout;
