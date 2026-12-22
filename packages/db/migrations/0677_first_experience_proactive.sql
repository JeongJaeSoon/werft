-- migrate:no-transaction
-- What an agent's first experience in a workspace needs: whether it speaks
-- first, a channel's listen change, introductions that offer tasks and wait
-- for a console-chosen channel's join, the publish DM and the notice an
-- introduction carries, the first day's record, and a turn's closed
-- repository reads.
--
-- Columns are nullable or have a constant default, so only the catalog
-- changes and no row is rewritten or backfilled. Every CHECK only widens, so
-- no row a release wrote fails it; a CHECK on a growing table is dropped and
-- added again NOT VALID in one statement, so no write lands between, then
-- validated in a statement of its own, so no scan holds a write lock
-- (channel_introductions and the read tallies are small and take theirs in
-- one statement). The foreign key is added NOT VALID and validated the same
-- way. The proposal key is built CONCURRENTLY and only then made the
-- constraint, in the statement that drops the old one, so task_proposals is
-- never without a key; the cards' partial index is built again after the old
-- one is dropped, which only slows a redraw's scan while it builds.
--
-- Each ALTER would queue its table's writers behind it while it waits on
-- another session's lock, so the wait ends, and the migration is run again:
-- every statement may run again. An image before this one reads none of the
-- columns, writes none of the new values, and claims only the outbox kinds it
-- knows. To go back for good: drop the columns and constraints this adds.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turns" DROP CONSTRAINT IF EXISTS "conversation_turns_task_check", ADD CONSTRAINT "conversation_turns_task_check" CHECK (("conversation_turns"."task_draft" IS NULL OR "conversation_turns"."decision" IS NOT DISTINCT FROM 'spawn_task' OR "conversation_turns"."decision" IS NOT DISTINCT FROM 'propose_task') AND ("conversation_turns"."routed_session_id" IS NULL OR "conversation_turns"."decision" IS NOT DISTINCT FROM 'route_to_task') AND ("conversation_turns"."task_effect" IS NULL OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'spawn_task' AND "conversation_turns"."task_effect" IN ('opened','refused','failed','voided')) OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'route_to_task' AND "conversation_turns"."task_effect" IN ('routed','refused','failed','voided') AND ("conversation_turns"."task_effect" <> 'routed' OR "conversation_turns"."routed_session_id" IS NOT NULL)) OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'propose_task' AND "conversation_turns"."task_effect" IN ('proposed','open_proposal','open_work','expired_without_new_signal','rollout_not_on','no_thread','channel_mention_only')))) NOT VALID;--> statement-breakpoint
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
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'channel_introduction', 'publish_notice', 'channel_scope_notice', 'agent_admin_dm', 'listen_change', 'publish_dm')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_channel_check", ADD CONSTRAINT "slack_outbox_channel_check" CHECK ("slack_outbox"."channel_id" !~ '^[UW]' OR "slack_outbox"."kind" IN ('model_notice', 'approval_dm', 'agent_admin_dm', 'publish_dm')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_channel_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_conversation_reply_check", ADD CONSTRAINT "slack_outbox_conversation_reply_check" CHECK ((("slack_outbox"."kind" IN ('conversation_reply', 'task_proposal', 'channel_introduction')) = ("slack_outbox"."conversation_turn_id" IS NOT NULL) OR "slack_outbox"."kind" = 'channel_introduction') AND ("slack_outbox"."kind" NOT IN ('conversation_reply', 'task_proposal') OR ("slack_outbox"."session_id" IS NULL AND "slack_outbox"."session_link_id" IS NULL AND "slack_outbox"."thread_ts" <> '')) AND ("slack_outbox"."kind" <> 'channel_introduction' OR ("slack_outbox"."session_id" IS NULL AND "slack_outbox"."session_link_id" IS NULL AND "slack_outbox"."thread_ts" = ''))) NOT VALID;--> statement-breakpoint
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
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_settle_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_settle_idx" ON "slack_outbox" USING btree ("settle_next_at") WHERE "slack_outbox"."kind" IN ('input_notice', 'task_proposal', 'channel_introduction') AND "slack_outbox"."status" = 'sent' AND "slack_outbox"."settle_state" IS DISTINCT FROM 'abandoned' AND ("slack_outbox"."settle_state" IS DISTINCT FROM 'settled' OR "slack_outbox"."settle_uncertain_latest_at" IS NOT NULL);--> statement-breakpoint
RESET lock_timeout;
