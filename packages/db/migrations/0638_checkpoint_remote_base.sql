-- The commit a version 3 checkpoint's restore fetches from the session's
-- remote, so a claim can leave such a session to a worker that fetches it
-- without reading the object store. Null on every row from before and on
-- every version 2 checkpoint: nothing is filled. The column has no default,
-- so no row is rewritten. Commits would queue behind the statement while it
-- waits on a checkpoint's lock, so the wait ends, and the migration is run
-- again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "checkpoints" ADD COLUMN IF NOT EXISTS "remote_base_commit" text;--> statement-breakpoint
RESET lock_timeout;
