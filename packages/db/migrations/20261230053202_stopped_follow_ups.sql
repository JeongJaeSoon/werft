-- migrate:no-transaction
-- A follow-up that came due while its thread's work was stopped is held for
-- that, and names the session's turn it was told to; it ends as that work
-- closes, its note kept. A turn says how much of its message its person wrote.
-- The CHECKs only widen. They and the key are added NOT VALID, then validated in statements of their
-- own, so no scan holds a write lock. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" ADD COLUMN IF NOT EXISTS "told_turn_id" bigint;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN IF NOT EXISTS "own_message_length" integer;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" DROP CONSTRAINT IF EXISTS "conversation_follow_ups_told_turn_fk", ADD CONSTRAINT "conversation_follow_ups_told_turn_fk" FOREIGN KEY ("told_turn_id") REFERENCES "public"."turns"("id") ON DELETE cascade ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" VALIDATE CONSTRAINT "conversation_follow_ups_told_turn_fk";--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" DROP CONSTRAINT IF EXISTS "conversation_follow_ups_end_reason_check", ADD CONSTRAINT "conversation_follow_ups_end_reason_check" CHECK ("conversation_follow_ups"."end_reason" IS NULL OR "conversation_follow_ups"."end_reason" IN ('cancelled_by_person','cancelled_by_agent','arming_turn_unfinished','source_deleted','agent_stopped','no_admin','asker_gone','thread_left','channel_unreachable','channel_shared','sharing_unconfirmed','conversation_off','budget_refused','provider_refused','waits_for_person','server_down','thread_quiet','restarted','work_stopped','work_closed')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" VALIDATE CONSTRAINT "conversation_follow_ups_end_reason_check";--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" DROP CONSTRAINT IF EXISTS "conversation_follow_ups_shape_check", ADD CONSTRAINT "conversation_follow_ups_shape_check" CHECK ("conversation_follow_ups"."due_at" > "conversation_follow_ups"."created_at"
        AND ("conversation_follow_ups"."ended_by_user_id" IS NULL OR "conversation_follow_ups"."end_reason" IS NOT DISTINCT FROM 'cancelled_by_person')
        AND ("conversation_follow_ups"."held_at" IS NOT NULL) = ("conversation_follow_ups"."state" = 'held')
        AND ("conversation_follow_ups"."told_turn_id" IS NULL OR "conversation_follow_ups"."state" = 'woken')
        AND CASE "conversation_follow_ups"."state"
        WHEN 'pending' THEN "conversation_follow_ups"."note" IS NOT NULL AND "conversation_follow_ups"."end_reason" IS NULL AND "conversation_follow_ups"."ended_at" IS NULL
        WHEN 'held' THEN "conversation_follow_ups"."note" IS NOT NULL AND "conversation_follow_ups"."end_reason" IS NOT NULL AND "conversation_follow_ups"."end_reason" IN ('waits_for_person','thread_quiet','work_stopped') AND "conversation_follow_ups"."ended_at" IS NULL
        WHEN 'woken' THEN "conversation_follow_ups"."end_reason" IS NULL AND "conversation_follow_ups"."ended_at" IS NOT NULL AND ("conversation_follow_ups"."told_turn_id" IS NOT NULL OR ("conversation_follow_ups"."note" IS NULL AND "conversation_follow_ups"."woken_turn_id" IS NOT NULL))
        WHEN 'replaced' THEN "conversation_follow_ups"."note" IS NULL AND "conversation_follow_ups"."end_reason" IS NULL AND "conversation_follow_ups"."ended_at" IS NOT NULL
        WHEN 'cancelled' THEN "conversation_follow_ups"."note" IS NULL AND "conversation_follow_ups"."end_reason" IS NOT NULL AND "conversation_follow_ups"."end_reason" IN ('cancelled_by_person', 'cancelled_by_agent') AND "conversation_follow_ups"."ended_at" IS NOT NULL
        ELSE ("conversation_follow_ups"."note" IS NULL OR "conversation_follow_ups"."end_reason" IN ('restarted','work_closed')) AND "conversation_follow_ups"."end_reason" IS NOT NULL AND "conversation_follow_ups"."end_reason" NOT IN ('cancelled_by_person', 'cancelled_by_agent') AND "conversation_follow_ups"."ended_at" IS NOT NULL
      END) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" VALIDATE CONSTRAINT "conversation_follow_ups_shape_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "conversation_follow_ups_told_turn_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "conversation_follow_ups_told_turn_idx" ON "conversation_follow_ups" USING btree ("told_turn_id") WHERE "conversation_follow_ups"."told_turn_id" IS NOT NULL;--> statement-breakpoint
RESET lock_timeout;
