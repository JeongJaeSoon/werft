-- migrate:no-transaction
-- Whether a task its own rules closed had failed or waited on a recovery
-- decision. A nullable column with no default rewrites no row, and every
-- session that closed before it reads null. The ALTER would queue writers of
-- the table behind it while it waits on another session's lock, so the wait
-- ends, and the migration is run again: every statement may run again. An
-- image before this one never writes the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "closed_unfinished" boolean;--> statement-breakpoint
RESET lock_timeout;
