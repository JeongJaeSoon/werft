-- migrate:no-transaction
-- Read every minute, and empty but for what an older release left. Built
-- concurrently, and every statement may run again.
DROP INDEX CONCURRENTLY IF EXISTS "agent_handoffs_ask_left_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "agent_handoffs_ask_left_idx" ON "agent_handoffs" USING btree ("id") WHERE "agent_handoffs"."asked_text" IS NOT NULL AND "agent_handoffs"."title" IS NULL;
