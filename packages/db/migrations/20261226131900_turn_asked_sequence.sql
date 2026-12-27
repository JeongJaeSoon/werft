-- The turn whose work a later one goes on with, so that its answer goes where
-- that one was asked. An image before this one neither writes nor reads it.
--
-- Nullable, so no row is rewritten and none is backfilled. The ALTER would
-- queue writers behind it while it waits on another session's lock, so that
-- wait ends. It may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN IF NOT EXISTS "asked_sequence" integer;--> statement-breakpoint
RESET lock_timeout;