-- migrate:no-transaction
-- Two values for the session record. A task session's closed reason is
-- stamped with when it was first recorded: a nullable column with no default
-- rewrites no row, and every session that closed before it reads null. A
-- follow-up keeps its note after it ends: its shape CHECK no longer asks a
-- note of the pending alone, so those that ended before keep none. The CHECK
-- is added NOT VALID in one statement with the drop of any earlier one, so no
-- write lands between, then validated in a statement of its own, so no scan
-- holds a write lock. Writers of either table would queue behind each ALTER
-- while it waits on another session's lock, so the wait ends, and the
-- migration is run again: every statement may run again. An image before this
-- one never writes the column and still clears a note when it ends a
-- follow-up, which the new CHECK allows.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "task_closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" DROP CONSTRAINT IF EXISTS "conversation_follow_ups_shape_check", ADD CONSTRAINT "conversation_follow_ups_shape_check" CHECK ("conversation_follow_ups"."due_at" > "conversation_follow_ups"."created_at"
        AND ("conversation_follow_ups"."ended_by_user_id" IS NULL OR "conversation_follow_ups"."end_reason" IS NOT DISTINCT FROM 'cancelled_by_person')
        AND CASE "conversation_follow_ups"."state"
        WHEN 'pending' THEN "conversation_follow_ups"."note" IS NOT NULL AND "conversation_follow_ups"."end_reason" IS NULL AND "conversation_follow_ups"."ended_at" IS NULL
        WHEN 'woken' THEN "conversation_follow_ups"."end_reason" IS NULL AND "conversation_follow_ups"."ended_at" IS NOT NULL AND "conversation_follow_ups"."woken_turn_id" IS NOT NULL
        WHEN 'replaced' THEN "conversation_follow_ups"."end_reason" IS NULL AND "conversation_follow_ups"."ended_at" IS NOT NULL
        WHEN 'cancelled' THEN "conversation_follow_ups"."end_reason" IS NOT NULL AND "conversation_follow_ups"."end_reason" IN ('cancelled_by_person', 'cancelled_by_agent') AND "conversation_follow_ups"."ended_at" IS NOT NULL
        ELSE "conversation_follow_ups"."end_reason" IS NOT NULL AND "conversation_follow_ups"."end_reason" NOT IN ('cancelled_by_person', 'cancelled_by_agent') AND "conversation_follow_ups"."ended_at" IS NOT NULL
      END) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" VALIDATE CONSTRAINT "conversation_follow_ups_shape_check";--> statement-breakpoint
RESET lock_timeout;
