-- An admin's stop of a session, with the reason they gave and when
-- (`{"at", "reason"}`): resume and start_fresh refuse while it is set, so the
-- requester goes on in a new session. Nothing clears it. Sessions an admin
-- stopped before this column carry none and stay resumable.
-- The column is nullable with no default, so no row is rewritten. The
-- sessions writers would queue behind the ALTER while it waits on another
-- session's lock, so the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "admin_stop" jsonb;--> statement-breakpoint
RESET lock_timeout;
