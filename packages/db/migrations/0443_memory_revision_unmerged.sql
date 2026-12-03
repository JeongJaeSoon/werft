-- The lines a revision's harvest could not merge, as its worker was
-- answered, so a worker that lost the answer and asks again is told them
-- again. Nullable with no default: no row is rewritten, and a control host
-- from before the column writes revisions without it. The table's writers
-- would queue behind this statement while it waits on another session's
-- lock, so the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "memory_revisions" ADD COLUMN IF NOT EXISTS "unmerged" jsonb;--> statement-breakpoint
RESET lock_timeout;
