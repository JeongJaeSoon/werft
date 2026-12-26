-- migrate:no-transaction
-- The remote commit a checkpoint waiting on approval builds on, and how often
-- a session's restores succeeded. The default is a constant, so no row is
-- rewritten. sessions is written at every turn, and its writers would queue
-- behind the ALTER while it waits on another transaction's lock, so the wait
-- ends, and the migration is run again: every statement may run again. An
-- older image neither reads nor writes the columns.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "approval_checkpoints" ADD COLUMN IF NOT EXISTS "remote_base_commit" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "restore_success_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
RESET lock_timeout;
