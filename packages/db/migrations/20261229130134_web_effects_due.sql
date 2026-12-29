-- migrate:no-transaction
-- Which web turns still have something of them to be done. The rows there are
-- keep null: the default is set after the column is added. An older image
-- leaves the column alone, so the database marks its turns too. The index is
-- built concurrently, as turns are being written, and every statement may run
-- again: a build cut short leaves an invalid index, which the DROP removes.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN IF NOT EXISTS "web_effects_due" boolean;--> statement-breakpoint
ALTER TABLE "conversation_turns" ALTER COLUMN "web_effects_due" SET DEFAULT true;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "conversation_turns_web_effects_due_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "conversation_turns_web_effects_due_idx" ON "conversation_turns" USING btree ("created_at") WHERE "conversation_turns"."web_effects_due" AND "conversation_turns"."slack_status_reset_at" IS NOT NULL AND "conversation_turns"."slack_installation_id" IS NULL AND "conversation_turns"."origin" = 'm2' AND "conversation_turns"."requester_kind" = 'user';--> statement-breakpoint
RESET lock_timeout;
