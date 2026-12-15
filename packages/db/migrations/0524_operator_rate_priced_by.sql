-- migrate:no-transaction
-- A call priced by the operator's own rates for a model no price table names
-- records priced_by 'admin', on a session's call and on a conversation's
-- alike. 'litellm' and 'fallback' stay for the rows that hold them. Both
-- CHECKs only widen, so no row a release wrote fails them. Each is dropped
-- and added again NOT VALID in one statement, so no write lands between,
-- then validated in a statement of its own, so no scan holds a write lock.
-- Every statement may run again. An older image never writes 'admin' and
-- reads it as the text it is.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "provider_usage" DROP CONSTRAINT IF EXISTS "provider_usage_priced_by_check", ADD CONSTRAINT "provider_usage_priced_by_check" CHECK ("provider_usage"."priced_by" IN ('table', 'admin', 'litellm', 'unknown', 'fallback', 'unmetered')) NOT VALID;--> statement-breakpoint
ALTER TABLE "provider_usage" VALIDATE CONSTRAINT "provider_usage_priced_by_check";--> statement-breakpoint
ALTER TABLE "conversation_calls" DROP CONSTRAINT IF EXISTS "conversation_calls_priced_by_check", ADD CONSTRAINT "conversation_calls_priced_by_check" CHECK ("conversation_calls"."reserve_priced_by" IN ('table', 'admin', 'litellm', 'unknown', 'unmetered') AND "conversation_calls"."priced_by" IN ('table', 'admin', 'litellm', 'unknown', 'unmetered')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_calls" VALIDATE CONSTRAINT "conversation_calls_priced_by_check";--> statement-breakpoint
RESET lock_timeout;
