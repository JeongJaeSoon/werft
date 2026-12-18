-- migrate:no-transaction
-- The minute's sample also keeps how many sessions of every owner are idle,
-- failed, stopped and in all, counted to the end: the installation's figures
-- read them once a count past what a read counts at once is needed. Nullable
-- columns with no default, so no row is rewritten and every minute sampled
-- before reads null. The scheduler writes a sample each minute and would
-- queue behind the ALTER while it waits on another transaction's lock, so the
-- wait ends, and the migration is run again: every statement may run again.
-- An older image neither reads nor writes the columns.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "execution_queue_samples" ADD COLUMN IF NOT EXISTS "sessions_idle" integer;--> statement-breakpoint
ALTER TABLE "execution_queue_samples" ADD COLUMN IF NOT EXISTS "sessions_failed" integer;--> statement-breakpoint
ALTER TABLE "execution_queue_samples" ADD COLUMN IF NOT EXISTS "sessions_stopped" integer;--> statement-breakpoint
ALTER TABLE "execution_queue_samples" ADD COLUMN IF NOT EXISTS "sessions_total" integer;--> statement-breakpoint
RESET lock_timeout;
