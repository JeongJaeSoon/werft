-- When an emergency stop gave up what a conversation turn decided to say or
-- start, and what it stopped (agent, workspace or channel). An image before
-- this one neither writes nor reads them.
--
-- The columns are nullable, so no row is rewritten and none is backfilled.
-- Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN IF NOT EXISTS "given_up_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN IF NOT EXISTS "given_up_by" text;--> statement-breakpoint
RESET lock_timeout;
