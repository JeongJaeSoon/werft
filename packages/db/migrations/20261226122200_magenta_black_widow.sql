-- migrate:no-transaction
-- A question about a person's own account starts as a need its turn left, and
-- says when what was chosen was done; an attempt says its engine is to start
-- again; a session attached to a thread says which attempt listed its post
-- tool with no mark; and the outbox takes that tool's posts. The new columns
-- are nullable, so no row is rewritten. Every CHECK allows more than before,
-- so rows there pass and an older image's writes do too: each is added NOT
-- VALID, dropped first in the same statement so no write lands between, then
-- validated in a statement of its own. The ALTERs would queue writers behind
-- them while they wait on another session's lock, so that wait ends. An older
-- image sends no thread_post row and closes it as not_addressed, with the lines
-- to its session's requester; this image has those of the last day wait again,
-- and tells the requester of an older post. The outbox's new index finds both.
-- No image before this one writes a question, so the unique index finds no
-- pair. Every statement may run again after a failure part way.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN IF NOT EXISTS "relaunch_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "thread_personal_sessions" ADD COLUMN IF NOT EXISTS "unmarked_attempt_id" text;--> statement-breakpoint
ALTER TABLE "mcp_account_asks" ADD COLUMN IF NOT EXISTS "carried_out_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mcp_account_asks" DROP CONSTRAINT IF EXISTS "mcp_account_asks_offered_check", ADD CONSTRAINT "mcp_account_asks_offered_check" CHECK (cardinality("mcp_account_asks"."offered") <= 5 AND (cardinality("mcp_account_asks"."offered") >= 1 OR "mcp_account_asks"."state" IN ('needed', 'dropped')) AND "mcp_account_asks"."offered" <@ ARRAY['agent', 'personal', 'allow', 'review', 'decline']::text[]) NOT VALID;--> statement-breakpoint
ALTER TABLE "mcp_account_asks" VALIDATE CONSTRAINT "mcp_account_asks_offered_check";--> statement-breakpoint
ALTER TABLE "mcp_account_asks" DROP CONSTRAINT IF EXISTS "mcp_account_asks_state_check", ADD CONSTRAINT "mcp_account_asks_state_check" CHECK ("mcp_account_asks"."state" IN ('needed', 'open', 'chosen', 'dropped') AND ("mcp_account_asks"."state" = 'chosen') = ("mcp_account_asks"."chosen" IS NOT NULL) AND ("mcp_account_asks"."chosen" IS NULL) = ("mcp_account_asks"."remember" IS NULL) AND ("mcp_account_asks"."chosen" IS NULL) = ("mcp_account_asks"."chosen_at" IS NULL) AND ("mcp_account_asks"."chosen" IS NULL OR "mcp_account_asks"."chosen" = ANY("mcp_account_asks"."offered"))) NOT VALID;--> statement-breakpoint
ALTER TABLE "mcp_account_asks" VALIDATE CONSTRAINT "mcp_account_asks_state_check";--> statement-breakpoint
ALTER TABLE "mcp_account_asks" DROP CONSTRAINT IF EXISTS "mcp_account_asks_carried_out_check", ADD CONSTRAINT "mcp_account_asks_carried_out_check" CHECK ("mcp_account_asks"."carried_out_at" IS NULL OR "mcp_account_asks"."state" = 'chosen') NOT VALID;--> statement-breakpoint
ALTER TABLE "mcp_account_asks" VALIDATE CONSTRAINT "mcp_account_asks_carried_out_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'routine_proposal', 'channel_introduction', 'publish_notice', 'channel_scope_notice', 'agent_admin_dm', 'listen_change', 'publish_dm', 'look_around_post', 'look_around_proposal', 'budget_notice', 'finish_dm', 'thread_post', 'handoff_line')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "mcp_account_asks_turn_server_idx";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "mcp_account_asks_turn_server_idx" ON "mcp_account_asks" USING btree ("session_id","turn_sequence","server_id");--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "mcp_account_asks_todo_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "mcp_account_asks_todo_idx" ON "mcp_account_asks" USING btree ("opened_at") WHERE "mcp_account_asks"."state" = 'needed' OR ("mcp_account_asks"."state" = 'chosen' AND "mcp_account_asks"."carried_out_at" IS NULL);--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "mcp_account_asks_session_idx";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_attached_end_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_attached_end_idx" ON "slack_outbox" USING btree ("created_at") WHERE "slack_outbox"."session_link_id" IS NULL AND "slack_outbox"."kind" IN ('thread_post', 'notice') AND "slack_outbox"."status" IN ('failed', 'uncertain');
