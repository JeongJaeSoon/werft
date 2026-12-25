-- When an emergency stop gave up what a conversation turn decided to say. An
-- image before this one neither writes nor reads it.
--
-- The column is nullable, so no row is rewritten and none is backfilled.
-- Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN IF NOT EXISTS "given_up_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
