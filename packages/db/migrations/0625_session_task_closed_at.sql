-- migrate:no-transaction
-- When a task session's closed reason was first recorded, for the session
-- record. A nullable column with no default rewrites no row, and every
-- session that closed before it reads null. The ALTER would queue writers of
-- the table behind it while it waits on another session's lock, so the wait
-- ends, and the migration is run again: every statement may run again. An
-- image before this one never writes the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "task_closed_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
