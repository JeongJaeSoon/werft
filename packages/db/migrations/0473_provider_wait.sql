-- A conversation call the proxy kept its provider's 429 from the engine for
-- and asks again; a turn's try left waiting on its provider, and one ended
-- on a call larger than all the provider gives; what the provider's last
-- 429 said it gives a minute; and when a connection and model's line last
-- let a call out. None rewrites a row: each has no default
-- or a constant one, and a release that writes none reads null and false.
-- Writers of each table would queue behind its statement while it waits on
-- another session's lock, so the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_calls" ADD COLUMN IF NOT EXISTS "asked_again" boolean;--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" ADD COLUMN IF NOT EXISTS "waited_on_provider" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" ADD COLUMN IF NOT EXISTS "call_too_large" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "provider_throttles" ADD COLUMN IF NOT EXISTS "minute_input_tokens" bigint;--> statement-breakpoint
ALTER TABLE "provider_throttles" ADD COLUMN IF NOT EXISTS "last_out_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
