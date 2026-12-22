-- Since when `!mute` keeps the agent's conversation answers out of a
-- thread with no work; null, as every topic before this column, while they
-- go. The column is nullable with no default, so no row is rewritten. The
-- topic writers would queue behind the ALTER while it waits on another
-- session's lock, so the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_topics" ADD COLUMN IF NOT EXISTS "muted_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
