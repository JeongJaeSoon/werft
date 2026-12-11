-- migrate:no-transaction
-- When a queued try's retries were given up with no answer: its sealed input
-- is then kept for days rather than let go, and only the pass that lets such
-- inputs go at their deadline clears it. A nullable column with no default,
-- so no row is rewritten; an older image never sets it and lets the input go
-- at once, as before. The table's writers would queue behind the ALTER while
-- it waits on another session's lock, so the wait ends, and the migration is
-- run again. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turn_queue" ADD COLUMN IF NOT EXISTS "input_unanswered_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
