-- migrate:no-transaction
-- Read every minute, and all but empty: what an older release left, and work
-- with one of the posts that asked for it deleted. Built concurrently, and
-- every statement may run again.
DROP INDEX CONCURRENTLY IF EXISTS "agent_handoffs_ask_left_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "agent_handoffs_ask_left_idx" ON "agent_handoffs" USING btree ("id") WHERE "agent_handoffs"."asked_posts" IS NOT NULL AND "agent_handoffs"."title" IS NULL;
