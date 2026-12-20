-- migrate:no-transaction
-- A channel introduction offers up to three tasks in one post, each its own
-- proposal of the one turn that decided it. A proposal is named by its turn
-- and its place in it: `seq` is 0 for every proposal from before, which have
-- one a turn, and 0 to 2 after. The new key is built CONCURRENTLY and only
-- then made the constraint, in the statement that drops the old one, so the
-- table is never without a key and no write waits on a build; no row from
-- before collides under the wider key. The column has a constant default, so
-- no row is rewritten, and an older image's inserts name no seq and go on
-- working against it. A CHECK is dropped and added again NOT VALID in one
-- statement, so no write lands between, then validated in a statement of its
-- own, so no scan holds a write lock. channel_introductions gains the state
-- `greeted`, the fixed greeting a team with no budget is given; its CHECK
-- only widens, as does the outbox's, which lets that greeting, written by no
-- turn, be an introduction row with none. The introduction's card is redrawn as a proposal's post is, so
-- the partial index of the cards a redraw may owe takes its kind too; it is
-- built again, the old one dropped first, which only slows a redraw's scan
-- for as long as the build takes. A wait on another session's lock ends rather than queue the
-- tables' writers behind the ALTER, and the migration is run again: every
-- statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_seq_check", ADD CONSTRAINT "task_proposals_seq_check" CHECK ("task_proposals"."seq" BETWEEN 0 AND 2) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_seq_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "task_proposals_turn_seq_idx";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "task_proposals_turn_seq_idx" ON "task_proposals" USING btree ("turn_id","seq");--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_turn_uniq", DROP CONSTRAINT IF EXISTS "task_proposals_turn_seq_uniq", ADD CONSTRAINT "task_proposals_turn_seq_uniq" UNIQUE USING INDEX "task_proposals_turn_seq_idx";--> statement-breakpoint
ALTER TABLE "channel_introductions" DROP CONSTRAINT IF EXISTS "channel_introductions_state_check", ADD CONSTRAINT "channel_introductions_state_check" CHECK ("channel_introductions"."state" IN ('awaiting_approval', 'queued', 'turn_queued', 'recorded', 'posting', 'posted', 'silent', 'greeted', 'guests_present', 'withdrawn', 'expired'));--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_conversation_reply_check", ADD CONSTRAINT "slack_outbox_conversation_reply_check" CHECK ((("slack_outbox"."kind" IN ('conversation_reply', 'task_proposal', 'channel_introduction')) = ("slack_outbox"."conversation_turn_id" IS NOT NULL) OR "slack_outbox"."kind" = 'channel_introduction') AND ("slack_outbox"."kind" NOT IN ('conversation_reply', 'task_proposal') OR ("slack_outbox"."session_id" IS NULL AND "slack_outbox"."session_link_id" IS NULL AND "slack_outbox"."thread_ts" <> '')) AND ("slack_outbox"."kind" <> 'channel_introduction' OR ("slack_outbox"."session_id" IS NULL AND "slack_outbox"."session_link_id" IS NULL AND "slack_outbox"."thread_ts" = ''))) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_conversation_reply_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_settle_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_settle_idx" ON "slack_outbox" USING btree ("settle_next_at") WHERE "slack_outbox"."kind" IN ('input_notice', 'task_proposal', 'channel_introduction') AND "slack_outbox"."status" = 'sent' AND "slack_outbox"."settle_state" IS DISTINCT FROM 'abandoned' AND ("slack_outbox"."settle_state" IS DISTINCT FROM 'settled' OR "slack_outbox"."settle_uncertain_latest_at" IS NOT NULL);--> statement-breakpoint
RESET lock_timeout;
