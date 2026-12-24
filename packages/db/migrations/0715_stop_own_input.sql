-- migrate:no-transaction
-- A stop by someone who may stop a session's running turn but not control the
-- session: whose own queued input it took, and whether turns of others were
-- left queued, which a retry of the stop answers again. A nullable column and
-- a constant default, so no row is rewritten, and every row from before, as
-- every row an older image writes (it names neither column), reads as a stop
-- that took all the queued input. Stops are written while the ALTER would
-- wait on another session's lock, so the wait ends, and the migration is run
-- again: every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "session_stops" ADD COLUMN IF NOT EXISTS "own_input_of" uuid;--> statement-breakpoint
ALTER TABLE "session_stops" ADD COLUMN IF NOT EXISTS "others_wait" boolean DEFAULT false NOT NULL;--> statement-breakpoint
RESET lock_timeout;
