-- migrate:no-transaction
-- A channel introduction's turn: the `introduce` decision, the
-- `channel_introduction` outbox kind its post goes out as (at the top of its
-- channel, with its turn), and the introduction's own row moving from its
-- queue to its turn, its post or its close. The CHECKs of conversation_turns
-- and slack_outbox only widen, so no row a release wrote fails them; each is
-- dropped and added again NOT VALID in one statement, so no write lands
-- between, then validated in a statement of its own, so no scan holds a write
-- lock. channel_introductions is new and small: an introduction queued before
-- this is queued from its invite. The tables' writers would queue behind each
-- ALTER while it waits on another session's lock, so the wait ends, and the
-- migration is run again: every statement may run again. An image before this
-- one writes neither the decision nor the kind, and claims only the kinds it
-- knows.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turns" DROP CONSTRAINT IF EXISTS "conversation_turns_decision_check", ADD CONSTRAINT "conversation_turns_decision_check" CHECK ("conversation_turns"."decision" IN ('reply','route_to_task','spawn_task','no_reply','propose_task','introduce')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turns" VALIDATE CONSTRAINT "conversation_turns_decision_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'channel_introduction')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_conversation_reply_check", ADD CONSTRAINT "slack_outbox_conversation_reply_check" CHECK (("slack_outbox"."kind" IN ('conversation_reply', 'task_proposal', 'channel_introduction')) = ("slack_outbox"."conversation_turn_id" IS NOT NULL) AND ("slack_outbox"."kind" NOT IN ('conversation_reply', 'task_proposal') OR ("slack_outbox"."session_id" IS NULL AND "slack_outbox"."session_link_id" IS NULL AND "slack_outbox"."thread_ts" <> '')) AND ("slack_outbox"."kind" <> 'channel_introduction' OR ("slack_outbox"."session_id" IS NULL AND "slack_outbox"."session_link_id" IS NULL AND "slack_outbox"."thread_ts" = ''))) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_conversation_reply_check";--> statement-breakpoint
ALTER TABLE "channel_introductions" ADD COLUMN IF NOT EXISTS "queued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_introductions" ADD COLUMN IF NOT EXISTS "attempt" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_introductions" ADD COLUMN IF NOT EXISTS "turn_id" uuid;--> statement-breakpoint
ALTER TABLE "channel_introductions" ADD COLUMN IF NOT EXISTS "conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "channel_introductions" ADD COLUMN IF NOT EXISTS "topic_id" uuid;--> statement-breakpoint
ALTER TABLE "channel_introductions" ADD COLUMN IF NOT EXISTS "drafts" jsonb;--> statement-breakpoint
ALTER TABLE "channel_introductions" ADD COLUMN IF NOT EXISTS "posted_ts" text;--> statement-breakpoint
UPDATE "channel_introductions" SET "queued_at" = "created_at" WHERE "state" <> 'awaiting_approval' AND "queued_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_introductions_turn_idx" ON "channel_introductions" USING btree ("turn_id") WHERE "channel_introductions"."turn_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_introductions" DROP CONSTRAINT IF EXISTS "channel_introductions_state_check", ADD CONSTRAINT "channel_introductions_state_check" CHECK ("channel_introductions"."state" IN ('awaiting_approval', 'queued', 'turn_queued', 'recorded', 'posting', 'posted', 'silent', 'guests_present', 'withdrawn', 'expired'));--> statement-breakpoint
ALTER TABLE "channel_introductions" DROP CONSTRAINT IF EXISTS "channel_introductions_turn_check", ADD CONSTRAINT "channel_introductions_turn_check" CHECK (("channel_introductions"."queued_at" IS NULL) = ("channel_introductions"."state" = 'awaiting_approval') AND ("channel_introductions"."turn_id" IS NOT NULL OR "channel_introductions"."state" NOT IN ('turn_queued', 'recorded', 'posting', 'posted', 'silent')) AND "channel_introductions"."attempt" BETWEEN 0 AND 3 AND ("channel_introductions"."posted_ts" IS NULL OR "channel_introductions"."posted_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$'));--> statement-breakpoint
RESET lock_timeout;
