-- Beside a turn permit's refusal by its account's limit, whether the month's
-- tokens of unknown price refused the call too, so the thread's notice names
-- both. Nullable with no default: no row is rewritten, and an older image,
-- which names its columns, neither writes nor reads it (null reads as not
-- too). It may run again.
ALTER TABLE "conversation_turn_permits" ADD COLUMN IF NOT EXISTS "unknown_price_too" boolean;
