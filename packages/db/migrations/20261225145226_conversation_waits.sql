-- migrate:no-transaction
-- A wait armed in a conversation keeps the mention it rests on, and may end
-- as its channel is shared or its repository is out of the agent's reach.
-- The column is nullable, so no row is rewritten. Nothing armed a wait in a
-- conversation before this, so no row has a topic and the narrower place
-- check holds for all of them. Each CHECK is dropped and added again NOT
-- VALID in one statement, so no write lands between, then validated in a
-- statement of its own, so no scan holds a write lock. The index is built
-- concurrently. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "agent_waits" ADD COLUMN IF NOT EXISTS "source_ts" text;--> statement-breakpoint
ALTER TABLE "agent_waits" DROP CONSTRAINT IF EXISTS "agent_waits_end_reason_check", ADD CONSTRAINT "agent_waits_end_reason_check" CHECK ("agent_waits"."end_reason" IS NULL OR "agent_waits"."end_reason" IN ('done','expired','cancelled_by_person','cancelled_by_agent','push_cancelled','place_gone','channel_shared','repository_gone','asker_gone','needs_person','restarted')) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_waits" VALIDATE CONSTRAINT "agent_waits_end_reason_check";--> statement-breakpoint
ALTER TABLE "agent_waits" DROP CONSTRAINT IF EXISTS "agent_waits_place_check", ADD CONSTRAINT "agent_waits_place_check" CHECK (("agent_waits"."session_id" IS NULL) = ("agent_waits"."armed_turn_sequence" IS NULL)
        AND ("agent_waits"."topic_id" IS NULL) = ("agent_waits"."armed_turn_id" IS NULL)
        AND ("agent_waits"."topic_id" IS NULL) = ("agent_waits"."source_ts" IS NULL)
        AND num_nonnulls("agent_waits"."session_id", "agent_waits"."topic_id") = 1) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_waits" VALIDATE CONSTRAINT "agent_waits_place_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "inbound_events_conversation_turn_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "inbound_events_conversation_turn_idx" ON "inbound_events" USING btree ("conversation_turn_id") WHERE "inbound_events"."conversation_turn_id" IS NOT NULL;--> statement-breakpoint
RESET lock_timeout;
