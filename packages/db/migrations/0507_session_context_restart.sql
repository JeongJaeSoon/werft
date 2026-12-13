-- migrate:no-transaction
-- A restart of a session's context: when a person asked for it, and the
-- checkpoint whose workspace alone the next workers bring back until one of
-- the new context commits. Two nullable columns with no default, so no row is
-- rewritten and every session from before reads null (no restart asked,
-- nothing to bring back). sessions is written at every turn, and its writers
-- would queue behind the ALTER while it waits on another session's lock, so
-- the wait ends, and the migration is run again: every statement may run
-- again. An older image neither reads nor writes the columns.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "context_restart_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "workspace_restore_revision" integer;--> statement-breakpoint
RESET lock_timeout;
