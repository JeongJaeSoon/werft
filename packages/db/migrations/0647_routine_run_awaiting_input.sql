-- migrate:no-transaction
-- A skipped routine run says its time came while the work it would have
-- joined was paused on a request nobody answered. A column with a constant
-- default rewrites no row: every run that was there reads as false. Writers of
-- the table would queue behind the ALTER while it waits on another session's
-- lock, so the wait ends, and the migration is run again: the statement may
-- run again. An image before this one never reads or writes the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "routine_runs" ADD COLUMN IF NOT EXISTS "awaiting_input" boolean DEFAULT false NOT NULL;--> statement-breakpoint
RESET lock_timeout;
