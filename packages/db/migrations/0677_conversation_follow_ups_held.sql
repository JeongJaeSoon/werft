-- migrate:no-transaction
-- A follow-up may be held: open, its note kept, waiting for a person. The
-- three CHECKs only widen, so no row a release wrote fails them. Each is
-- dropped and added again NOT VALID in one statement, so no write lands
-- between, then validated in a statement of its own, so no scan holds a
-- write lock. One open follow-up per thread is a pending or a held one: the
-- new unique index is built beside the old one before that goes. Every
-- statement may run again. No release writes a held row yet. `held_at` is the
-- time it was held: a nullable column with no default, so no row is
-- rewritten, and set only on a held row.
SET lock_timeout = '30s';--> statement-breakpoint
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
RESET lock_timeout;
