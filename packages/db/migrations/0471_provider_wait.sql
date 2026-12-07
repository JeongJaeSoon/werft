-- A conversation call the proxy kept its provider's 429 from the engine for
-- and asks again, and a turn's try left waiting on its provider. Neither
-- rewrites a row: the first has no default, the second a constant one, and
-- a release that writes neither reads null and false. Writers of each table
-- would queue behind its statement while it waits on another session's
-- lock, so the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_calls" ADD COLUMN IF NOT EXISTS "asked_again" boolean;--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" ADD COLUMN IF NOT EXISTS "waited_on_provider" boolean DEFAULT false NOT NULL;--> statement-breakpoint
RESET lock_timeout;
