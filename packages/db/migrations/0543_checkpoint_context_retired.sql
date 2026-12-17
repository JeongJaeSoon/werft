-- When a session's context was given up (start_fresh, a restart) while this
-- revision was its pointer or the fallback base it ran on. The first
-- checkpoint of the new context is built on none, so collection's walk from
-- the pointer no longer reaches the revision; collection keeps what the
-- manifest of a row with this set names, the transcript and the workspace of
-- the context given up. Rows retired before this column carry none:
-- collection reads sessions.context_reset_checkpoint_revision beside it, the
-- last one each session retired.
-- The column is nullable with no default, so no row is rewritten. The
-- checkpoints writers would queue behind the ALTER while it waits on another
-- session's lock, so the wait ends, and the migration is run again.
-- The previous release reads no new column and runs on the migrated
-- database. To go back for good: drop the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "checkpoints" ADD COLUMN IF NOT EXISTS "context_retired_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
