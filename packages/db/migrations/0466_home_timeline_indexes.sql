-- migrate:no-transaction
-- The home timeline reads a time window of ended turns, asked inputs and a
-- workspace's channel replies, newest first. All three tables grow with use,
-- so the indexes are built CONCURRENTLY. Each statement may run again: a build
-- cut short leaves an invalid index, which the DROP removes before the next
-- try. A control host from before the indexes never reads them.
DROP INDEX CONCURRENTLY IF EXISTS "conversation_turns_workspace_reply_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "conversation_turns_workspace_reply_idx" ON "conversation_turns" USING btree ("workspace_id","ended_at") WHERE "conversation_turns"."decision" = 'reply';--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "pending_requests_created_at_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "pending_requests_created_at_idx" ON "pending_requests" USING btree ("created_at");--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "turns_ended_at_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "turns_ended_at_idx" ON "turns" USING btree ("ended_at") WHERE "turns"."ended_at" IS NOT NULL;
