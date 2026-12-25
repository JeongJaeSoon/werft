-- migrate:no-transaction
-- When Slack is asked again about the writers that keep a wait from going on,
-- and how often it was. An image before this one writes neither: it ends such
-- a wait at once, as before.
--
-- Adding the columns rewrites no row, and the index is built concurrently, so
-- no scan holds a write lock. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "agent_waits" ADD COLUMN IF NOT EXISTS "author_check_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_waits" ADD COLUMN IF NOT EXISTS "author_checks" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "agent_waits_author_check_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "agent_waits_author_check_idx" ON "agent_waits" USING btree ("author_check_at") WHERE "agent_waits"."author_check_at" IS NOT NULL;--> statement-breakpoint
RESET lock_timeout;
