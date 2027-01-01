-- migrate:no-transaction
-- What later threads took from one is found by it as it is deleted. Built
-- concurrently, and every statement may run again.
DROP INDEX CONCURRENTLY IF EXISTS "message_files_from_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "message_files_from_idx" ON "message_files" USING gin ("from_session_ids") WHERE "message_files"."from_session_ids" IS NOT NULL;
