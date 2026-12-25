-- migrate:no-transaction
-- Starting a session over ends what it waited for, and a person may arm each
-- of those again. An ended row keeps its note till its date for that, the new
-- row names the one it came of, and a wait says whose request it now carries
-- on. A restart keeps where in the conversation it was made and by whom.
-- The columns are nullable or have a constant default, so no row is rewritten.
-- Each CHECK only widens: dropped and added again NOT VALID in one statement,
-- so no write lands between, then validated in a statement of its own, so no
-- scan holds a write lock. The indexes are built concurrently. Every
-- statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "session_stops" ADD COLUMN IF NOT EXISTS "through_turn" integer, ADD COLUMN IF NOT EXISTS "by_user_id" uuid, ADD COLUMN IF NOT EXISTS "requests_cancelled" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_waits" ADD COLUMN IF NOT EXISTS "rearmed_from" uuid, ADD COLUMN IF NOT EXISTS "asker_root" jsonb;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" ADD COLUMN IF NOT EXISTS "rearmed_from" uuid;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" DROP CONSTRAINT IF EXISTS "conversation_follow_ups_end_reason_check", ADD CONSTRAINT "conversation_follow_ups_end_reason_check" CHECK ("conversation_follow_ups"."end_reason" IS NULL OR "conversation_follow_ups"."end_reason" IN ('cancelled_by_person','cancelled_by_agent','arming_turn_unfinished','source_deleted','agent_stopped','no_admin','channel_unreachable','channel_shared','sharing_unconfirmed','conversation_off','budget_refused','provider_refused','waits_for_person','server_down','thread_quiet','restarted')) NOT VALID;--> statement-breakpoint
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
        ELSE ("conversation_follow_ups"."note" IS NULL OR "conversation_follow_ups"."end_reason" = 'restarted') AND "conversation_follow_ups"."end_reason" IS NOT NULL AND "conversation_follow_ups"."end_reason" NOT IN ('cancelled_by_person', 'cancelled_by_agent') AND "conversation_follow_ups"."ended_at" IS NOT NULL
      END) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" VALIDATE CONSTRAINT "conversation_follow_ups_shape_check";--> statement-breakpoint
ALTER TABLE "agent_waits" DROP CONSTRAINT IF EXISTS "agent_waits_end_reason_check", ADD CONSTRAINT "agent_waits_end_reason_check" CHECK ("agent_waits"."end_reason" IS NULL OR "agent_waits"."end_reason" IN ('done','expired','cancelled_by_person','cancelled_by_agent','push_cancelled','place_gone','asker_gone','needs_person','restarted')) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_waits" VALIDATE CONSTRAINT "agent_waits_end_reason_check";--> statement-breakpoint
ALTER TABLE "agent_waits" DROP CONSTRAINT IF EXISTS "agent_waits_ended_check", ADD CONSTRAINT "agent_waits_ended_check" CHECK (CASE "agent_waits"."state"
        WHEN 'ended' THEN "agent_waits"."end_reason" IS NOT NULL AND "agent_waits"."ended_at" IS NOT NULL AND ("agent_waits"."note" IS NULL OR "agent_waits"."end_reason" = 'restarted')
        ELSE "agent_waits"."end_reason" IS NULL AND "agent_waits"."ended_at" IS NULL
      END) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_waits" VALIDATE CONSTRAINT "agent_waits_ended_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "conversation_follow_ups_rearmed_from_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "conversation_follow_ups_rearmed_from_uniq" ON "conversation_follow_ups" USING btree ("rearmed_from") WHERE "conversation_follow_ups"."rearmed_from" IS NOT NULL;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "conversation_follow_ups_kept_note_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "conversation_follow_ups_kept_note_idx" ON "conversation_follow_ups" USING btree ("due_at") WHERE "conversation_follow_ups"."state" = 'dropped' AND "conversation_follow_ups"."note" IS NOT NULL;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "agent_waits_rearmed_from_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "agent_waits_rearmed_from_uniq" ON "agent_waits" USING btree ("rearmed_from") WHERE "agent_waits"."rearmed_from" IS NOT NULL;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "agent_waits_kept_note_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "agent_waits_kept_note_idx" ON "agent_waits" USING btree ("expires_at") WHERE "agent_waits"."state" = 'ended' AND "agent_waits"."note" IS NOT NULL;--> statement-breakpoint
RESET lock_timeout;
