-- migrate:no-transaction
-- The turn-ending pass walks a web input's turns not ended yet, which have
-- no Slack installation: a partial index of those alone, built
-- concurrently, so the walk reads no more than they are. The new column is
-- null everywhere; no row is rewritten. The table's writers would queue
-- behind the ALTER while it waits on another session's lock, so that wait
-- ends, and the migration is run again. Every statement may run again: a
-- failure part way leaves the ones before it committed, and the next run
-- starts from the top.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN IF NOT EXISTS "requeued_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "conversation_turns_web_status_due_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "conversation_turns_web_status_due_idx" ON "conversation_turns" USING btree ("created_at") WHERE "conversation_turns"."slack_status_reset_at" IS NULL AND "conversation_turns"."slack_installation_id" IS NULL AND "conversation_turns"."origin" = 'm2' AND "conversation_turns"."requester_kind" = 'user';
