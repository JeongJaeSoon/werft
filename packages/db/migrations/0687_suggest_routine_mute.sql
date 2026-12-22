-- migrate:no-transaction
-- What four features need at once: speaking first (an agent's first
-- experience in a workspace, a channel's listen change, introductions that
-- offer tasks and wait for a console-chosen channel's join, the publish DM and
-- the notice an introduction carries, the first day's record, and a turn's
-- closed repository reads), a routine drafted in a Slack channel (the turn's
-- `routine_draft`, the `routine_proposals` table its card opens and the
-- `routine_proposal` outbox kind), `!mute` on a thread (`muted_at`), and a
-- held follow-up (`held_at`, and one open follow-up per thread, pending or
-- held; no release writes a held row yet).
--
-- Columns are nullable or have a constant default, so only the catalog changes
-- and no row is rewritten or backfilled. Every CHECK only widens or holds of
-- every row already written (none has the new column or value yet), so no row a
-- release wrote fails it. A CHECK on a growing table is dropped and added again
-- NOT VALID in one statement, so no write lands between, then validated in a
-- statement of its own, so no scan holds a write lock (channel_introductions
-- and the read tallies are small and take theirs in one statement). Foreign
-- keys on growing tables are added NOT VALID and validated the same way. The
-- proposal key is built CONCURRENTLY and only then made the constraint, in the
-- statement that drops the old one, so task_proposals is never without a key.
-- The cards' partial index is built again after the old one is dropped, which
-- only slows a redraw's scan while it builds.
--
-- Each ALTER would queue its table's writers behind it while it waits on
-- another session's lock, so the wait ends, and the migration is run again:
-- every statement may run again. An image before this one reads none of the
-- columns and writes none of the new values. It claims only the outbox kinds it
-- knows, so go back to one only with no row of a new kind left unsent.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_topics" ADD COLUMN IF NOT EXISTS "muted_at" timestamp with time zone;--> statement-breakpoint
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
ALTER TABLE "conversation_turns" DROP CONSTRAINT IF EXISTS "conversation_turns_task_check", ADD CONSTRAINT "conversation_turns_task_check" CHECK (("conversation_turns"."task_draft" IS NULL OR "conversation_turns"."decision" IS NOT DISTINCT FROM 'spawn_task' OR "conversation_turns"."decision" IS NOT DISTINCT FROM 'propose_task') AND ("conversation_turns"."routed_session_id" IS NULL OR "conversation_turns"."decision" IS NOT DISTINCT FROM 'route_to_task') AND ("conversation_turns"."task_effect" IS NULL OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'spawn_task' AND "conversation_turns"."task_effect" IN ('opened','refused','failed','voided')) OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'route_to_task' AND "conversation_turns"."task_effect" IN ('routed','refused','failed','voided') AND ("conversation_turns"."task_effect" <> 'routed' OR "conversation_turns"."routed_session_id" IS NOT NULL)) OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'propose_task' AND "conversation_turns"."task_effect" IN ('proposed','open_proposal','open_work','expired_without_new_signal','rollout_not_on','no_thread','channel_mention_only','muted')) OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'propose_routine' AND "conversation_turns"."task_effect" IN ('proposed','no_run_left','no_thread','muted')))) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turns" VALIDATE CONSTRAINT "conversation_turns_task_check";--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "proactive_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "shadow_day_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "shadow_day_ended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "surface_bindings" ADD COLUMN IF NOT EXISTS "listen_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "surface_bindings" ADD COLUMN IF NOT EXISTS "listen_changed_by" uuid;--> statement-breakpoint
ALTER TABLE "surface_bindings" ADD COLUMN IF NOT EXISTS "listen_changed_via" text;--> statement-breakpoint
ALTER TABLE "surface_bindings" DROP CONSTRAINT IF EXISTS "surface_bindings_listen_changed_by_users_id_fk", ADD CONSTRAINT "surface_bindings_listen_changed_by_users_id_fk" FOREIGN KEY ("listen_changed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "surface_bindings" VALIDATE CONSTRAINT "surface_bindings_listen_changed_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "surface_bindings" DROP CONSTRAINT IF EXISTS "surface_bindings_listen_changed_check", ADD CONSTRAINT "surface_bindings_listen_changed_check" CHECK (num_nulls("surface_bindings"."listen_changed_at", "surface_bindings"."listen_changed_by", "surface_bindings"."listen_changed_via") IN (0, 3) AND "surface_bindings"."listen_changed_via" IN ('slack', 'web')) NOT VALID;--> statement-breakpoint
ALTER TABLE "surface_bindings" VALIDATE CONSTRAINT "surface_bindings_listen_changed_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'routine_proposal', 'channel_introduction', 'publish_notice', 'channel_scope_notice', 'agent_admin_dm', 'listen_change', 'publish_dm')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_channel_check", ADD CONSTRAINT "slack_outbox_channel_check" CHECK ("slack_outbox"."channel_id" !~ '^[UW]' OR "slack_outbox"."kind" IN ('model_notice', 'approval_dm', 'agent_admin_dm', 'publish_dm')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_channel_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_conversation_reply_check", ADD CONSTRAINT "slack_outbox_conversation_reply_check" CHECK ((("slack_outbox"."kind" IN ('conversation_reply', 'task_proposal', 'routine_proposal', 'channel_introduction')) = ("slack_outbox"."conversation_turn_id" IS NOT NULL) OR "slack_outbox"."kind" = 'channel_introduction') AND ("slack_outbox"."kind" NOT IN ('conversation_reply', 'task_proposal', 'routine_proposal') OR ("slack_outbox"."session_id" IS NULL AND "slack_outbox"."session_link_id" IS NULL AND "slack_outbox"."thread_ts" <> '')) AND ("slack_outbox"."kind" <> 'channel_introduction' OR ("slack_outbox"."session_id" IS NULL AND "slack_outbox"."session_link_id" IS NULL AND "slack_outbox"."thread_ts" = ''))) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_conversation_reply_check";--> statement-breakpoint
ALTER TABLE "slack_apps" ADD COLUMN IF NOT EXISTS "notice_outbox_key" text;--> statement-breakpoint
ALTER TABLE "channel_introductions" ALTER COLUMN "inviter_slack_user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_introductions" DROP CONSTRAINT IF EXISTS "channel_introductions_state_check", ADD CONSTRAINT "channel_introductions_state_check" CHECK ("channel_introductions"."state" IN ('awaiting_join', 'awaiting_approval', 'queued', 'turn_queued', 'recorded', 'posting', 'posted', 'silent', 'greeted', 'guests_present', 'withdrawn', 'expired'));--> statement-breakpoint
ALTER TABLE "channel_introductions" DROP CONSTRAINT IF EXISTS "channel_introductions_turn_check", ADD CONSTRAINT "channel_introductions_turn_check" CHECK (("channel_introductions"."queued_at" IS NULL) = ("channel_introductions"."state" IN ('awaiting_join', 'awaiting_approval')) AND ("channel_introductions"."turn_id" IS NOT NULL OR "channel_introductions"."state" NOT IN ('turn_queued', 'recorded', 'posting', 'posted', 'silent')) AND "channel_introductions"."attempt" BETWEEN 0 AND 3 AND ("channel_introductions"."posted_ts" IS NULL OR "channel_introductions"."posted_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$'));--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" ADD COLUMN IF NOT EXISTS "repository_reads_closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversation_repository_read_tallies" DROP CONSTRAINT IF EXISTS "conversation_repository_read_tallies_tool_check", ADD CONSTRAINT "conversation_repository_read_tallies_tool_check" CHECK ("conversation_repository_read_tallies"."tool" IN ('list_repositories','read_repository_tree','read_repository_file','read_pull_request','read_pull_request_files','read_ci_status','read_ci_log'));--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_seq_check", ADD CONSTRAINT "task_proposals_seq_check" CHECK ("task_proposals"."seq" BETWEEN 0 AND 2) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_seq_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "task_proposals_turn_seq_idx";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "task_proposals_turn_seq_idx" ON "task_proposals" USING btree ("turn_id","seq");--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_turn_uniq", DROP CONSTRAINT IF EXISTS "task_proposals_turn_seq_uniq", ADD CONSTRAINT "task_proposals_turn_seq_uniq" UNIQUE USING INDEX "task_proposals_turn_seq_idx";--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" ADD COLUMN IF NOT EXISTS "held_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" DROP CONSTRAINT IF EXISTS "conversation_follow_ups_state_check", ADD CONSTRAINT "conversation_follow_ups_state_check" CHECK ("conversation_follow_ups"."state" IN ('pending','woken','cancelled','replaced','dropped','held')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" VALIDATE CONSTRAINT "conversation_follow_ups_state_check";--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" DROP CONSTRAINT IF EXISTS "conversation_follow_ups_end_reason_check", ADD CONSTRAINT "conversation_follow_ups_end_reason_check" CHECK ("conversation_follow_ups"."end_reason" IS NULL OR "conversation_follow_ups"."end_reason" IN ('cancelled_by_person','cancelled_by_agent','arming_turn_unfinished','source_deleted','agent_stopped','no_admin','channel_unreachable','conversation_off','budget_refused','waits_for_person','server_down','thread_quiet')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" VALIDATE CONSTRAINT "conversation_follow_ups_end_reason_check";--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" DROP CONSTRAINT IF EXISTS "conversation_follow_ups_shape_check", ADD CONSTRAINT "conversation_follow_ups_shape_check" CHECK ("conversation_follow_ups"."due_at" > "conversation_follow_ups"."created_at"
        AND ("conversation_follow_ups"."ended_by_user_id" IS NULL OR "conversation_follow_ups"."end_reason" IS NOT DISTINCT FROM 'cancelled_by_person')
        AND ("conversation_follow_ups"."held_at" IS NOT NULL) = ("conversation_follow_ups"."state" = 'held')
        AND CASE "conversation_follow_ups"."state"
        WHEN 'pending' THEN "conversation_follow_ups"."note" IS NOT NULL AND "conversation_follow_ups"."end_reason" IS NULL AND "conversation_follow_ups"."ended_at" IS NULL
        WHEN 'held' THEN "conversation_follow_ups"."note" IS NOT NULL AND "conversation_follow_ups"."end_reason" IS NOT NULL AND "conversation_follow_ups"."end_reason" IN ('waits_for_person','thread_quiet') AND "conversation_follow_ups"."ended_at" IS NULL
        WHEN 'woken' THEN "conversation_follow_ups"."note" IS NULL AND "conversation_follow_ups"."end_reason" IS NULL AND "conversation_follow_ups"."ended_at" IS NOT NULL AND "conversation_follow_ups"."woken_turn_id" IS NOT NULL
        WHEN 'replaced' THEN "conversation_follow_ups"."note" IS NULL AND "conversation_follow_ups"."end_reason" IS NULL AND "conversation_follow_ups"."ended_at" IS NOT NULL
        WHEN 'cancelled' THEN "conversation_follow_ups"."note" IS NULL AND "conversation_follow_ups"."end_reason" IS NOT NULL AND "conversation_follow_ups"."end_reason" IN ('cancelled_by_person', 'cancelled_by_agent') AND "conversation_follow_ups"."ended_at" IS NOT NULL
        ELSE "conversation_follow_ups"."note" IS NULL AND "conversation_follow_ups"."end_reason" IS NOT NULL AND "conversation_follow_ups"."end_reason" NOT IN ('cancelled_by_person', 'cancelled_by_agent') AND "conversation_follow_ups"."ended_at" IS NOT NULL
      END) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" VALIDATE CONSTRAINT "conversation_follow_ups_shape_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "conversation_follow_ups_open_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "conversation_follow_ups_open_uniq" ON "conversation_follow_ups" USING btree ("agent_id","topic_id") WHERE "conversation_follow_ups"."state" IN ('pending', 'held');--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "conversation_follow_ups_pending_uniq";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_settle_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_settle_idx" ON "slack_outbox" USING btree ("settle_next_at") WHERE "slack_outbox"."kind" IN ('input_notice', 'task_proposal', 'routine_proposal', 'channel_introduction') AND "slack_outbox"."status" = 'sent' AND "slack_outbox"."settle_state" IS DISTINCT FROM 'abandoned' AND ("slack_outbox"."settle_state" IS DISTINCT FROM 'settled' OR "slack_outbox"."settle_uncertain_latest_at" IS NOT NULL);--> statement-breakpoint
RESET lock_timeout;
