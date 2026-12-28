-- migrate:no-transaction
-- Each agent's session that worked last, which the overview reads. Built
-- concurrently, as sessions are being written, and every statement may run
-- again: a build cut short leaves an invalid index, which the DROP removes. An
-- older image never reads it.
SET lock_timeout = '30s';--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "sessions_release_last_active_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sessions_release_last_active_idx" ON "sessions" USING btree ("agent_release_id",(coalesce("last_turn_at", "created_at")));--> statement-breakpoint
RESET lock_timeout;
