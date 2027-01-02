-- migrate:no-transaction
-- Read every minute, and all but empty: the turns that stay with nothing said
-- once their message is deleted. Built concurrently, and every statement may
-- run again.
DROP INDEX CONCURRENTLY IF EXISTS "conversation_turns_emptied_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "conversation_turns_emptied_idx" ON "conversation_turns" USING btree ("id") WHERE "conversation_turns"."decision" IS NOT NULL AND "conversation_turns"."decision_reason" IS NULL;
