-- When GitHub refused one of a turn's repository reads for its rate limit,
-- so the turn asks GitHub nothing more. Rows made before it stay null and
-- read as not refused, as an older image's writes do. No default, so no row
-- is rewritten; writers of "conversation_turn_permits" would queue behind the
-- ALTER while it waits on another session's lock, so the wait ends, and the
-- migration is run again: every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" ADD COLUMN IF NOT EXISTS "repository_reads_closed_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
