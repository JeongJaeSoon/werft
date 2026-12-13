-- migrate:no-transaction
-- The end a conversation turn's lease was given, kept from its runtime's
-- first beat on: from then lease_expires_at follows the beats (30 s after the
-- last one) and this holds the end it never passes. A nullable column with no
-- default, so no row is rewritten, and every lease from before, as every one
-- a runtime never beats for, reads null and runs to its lease_expires_at as
-- it did. The queue's writers would wait behind the ALTER while it waits on
-- another session's lock, so the wait ends, and the migration is run again:
-- the statement may run again. An older image neither reads nor writes the
-- column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turn_queue" ADD COLUMN IF NOT EXISTS "lease_ends_by" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
