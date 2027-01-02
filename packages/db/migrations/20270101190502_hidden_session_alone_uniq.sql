-- migrate:no-transaction
-- A session has one such row. Built concurrently, and every statement may run
-- again. The checks of the migration before are read against the rows there are
-- here, where nothing waits for it.
DROP INDEX CONCURRENTLY IF EXISTS "hidden_conversations_only_session_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "hidden_conversations_only_session_uniq" ON "hidden_conversations" USING btree ("only_session_id") WHERE "hidden_conversations"."only_session_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "hidden_conversations" VALIDATE CONSTRAINT "hidden_conversations_names_check";--> statement-breakpoint
ALTER TABLE "hidden_conversations" VALIDATE CONSTRAINT "hidden_conversations_state_check";
