-- migrate:no-transaction
-- A restart of a session's context: when a person asked for it, and the
-- checkpoint whose workspace alone the next workers bring back until one of
-- the new context commits. Two nullable columns with no default, so no row is
-- rewritten and every session from before reads null (no restart asked,
-- nothing to bring back). sessions is written at every turn, and its writers
-- would queue behind the ALTER while it waits on another session's lock, so
-- the wait ends, and the migration is run again: every statement may run
-- again. An older image neither reads nor writes the columns.
-- session_stops says which request a row replays, so a key a stop used is
-- not replayed for a restart or the other way. Every row from before was a
-- stop. A constant default is kept in the catalog, so no row is rewritten;
-- an older image's insert, which names no kind, writes a stop as it was.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "context_restart_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "workspace_restore_revision" integer;--> statement-breakpoint
ALTER TABLE "session_stops" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'stop' NOT NULL;--> statement-breakpoint
RESET lock_timeout;
