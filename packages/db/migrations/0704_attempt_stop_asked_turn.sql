-- migrate:no-transaction
-- The queued turn an attempt's worker was last asked to leave to a new
-- worker, so it is asked once per turn. One nullable column with no default,
-- so no row is rewritten and every attempt from before reads null (asked for
-- none). attempts is written at every heartbeat, and its writers would queue
-- behind the ALTER while it waits on another transaction's lock, so the wait
-- ends, and the migration is run again: every statement may run again. An
-- older image neither reads nor writes the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN IF NOT EXISTS "stop_asked_turn_id" bigint;--> statement-breakpoint
RESET lock_timeout;
