-- migrate:no-transaction
-- A session may wait for a time. Its row says when, and when it is looked at
-- next, in two nullable columns, so no row is rewritten. A session's row also
-- says when a person last renamed it, null for one renamed before. Every CHECK allows
-- more than before, so rows there pass and an older image's writes do too:
-- each is added NOT VALID, dropped first in the same statement so no write
-- lands between, then validated in a statement of its own. The ALTERs would
-- queue writers behind them while they wait on another session's lock, so that
-- wait ends. Every statement may run again after a failure part way.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "title_renamed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_waits" ADD COLUMN IF NOT EXISTS "due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_waits" ADD COLUMN IF NOT EXISTS "due_check_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_waits" DROP CONSTRAINT IF EXISTS "agent_waits_due_check", ADD CONSTRAINT "agent_waits_due_check" CHECK (("agent_waits"."due_at" IS NULL OR "agent_waits"."target_kind" = 'time')
        AND ("agent_waits"."due_check_at" IS NULL OR "agent_waits"."due_at" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_waits" VALIDATE CONSTRAINT "agent_waits_due_check";--> statement-breakpoint
ALTER TABLE "agent_waits" DROP CONSTRAINT IF EXISTS "agent_waits_target_kind_check", ADD CONSTRAINT "agent_waits_target_kind_check" CHECK ("agent_waits"."target_kind" IN ('pr_checks','pr_review','pr_merged','slack_reply','time')) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_waits" VALIDATE CONSTRAINT "agent_waits_target_kind_check";--> statement-breakpoint
ALTER TABLE "agent_waits" DROP CONSTRAINT IF EXISTS "agent_waits_target_check", ADD CONSTRAINT "agent_waits_target_check" CHECK (CASE
        WHEN "agent_waits"."target_kind" IN ('pr_checks', 'pr_review', 'pr_merged')
          THEN "agent_waits"."repository_id" IS NOT NULL AND char_length("agent_waits"."repository_id") BETWEEN 1 AND 256
            AND coalesce("agent_waits"."pull_request_number" > 0 OR ("agent_waits"."pull_request_number" = 0 AND "agent_waits"."commit_sha" IS NOT NULL), "agent_waits"."push_intent_id" IS NOT NULL)
            AND "agent_waits"."slack_thread_key" IS NULL
        WHEN "agent_waits"."target_kind" = 'slack_reply'
          THEN "agent_waits"."slack_thread_key" IS NOT NULL AND char_length("agent_waits"."slack_thread_key") BETWEEN 1 AND 256
            AND "agent_waits"."repository_id" IS NULL AND "agent_waits"."pull_request_number" IS NULL
        WHEN "agent_waits"."target_kind" = 'time'
          THEN "agent_waits"."due_at" IS NOT NULL AND "agent_waits"."session_id" IS NOT NULL
            AND coalesce("agent_waits"."repository_id" = '-' AND "agent_waits"."pull_request_number" = -1, false)
            AND "agent_waits"."slack_thread_key" IS NULL
      END) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_waits" VALIDATE CONSTRAINT "agent_waits_target_check";--> statement-breakpoint
ALTER TABLE "inbound_events" DROP CONSTRAINT IF EXISTS "inbound_events_source_check", ADD CONSTRAINT "inbound_events_source_check" CHECK ("inbound_events"."source" IN ('github_read','slack','werft_push','werft_clock')) NOT VALID;--> statement-breakpoint
ALTER TABLE "inbound_events" VALIDATE CONSTRAINT "inbound_events_source_check";--> statement-breakpoint
ALTER TABLE "inbound_events" DROP CONSTRAINT IF EXISTS "inbound_events_kind_check", ADD CONSTRAINT "inbound_events_kind_check" CHECK ("inbound_events"."kind" IN ('pr_checks','pr_review','pr_merged','slack_reply','time')) NOT VALID;--> statement-breakpoint
ALTER TABLE "inbound_events" VALIDATE CONSTRAINT "inbound_events_kind_check";--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "agent_waits_due_check_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "agent_waits_due_check_idx" ON "agent_waits" USING btree ("due_check_at") WHERE "agent_waits"."state" = 'waiting' AND "agent_waits"."due_at" IS NOT NULL;
