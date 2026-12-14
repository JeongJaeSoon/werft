-- A run's session tokens when it ended, so what it used stays put while a
-- person goes on in its thread. Rows ended before this stay null. Adding the
-- column locks routine_runs; a write to it would queue behind a wait on
-- another session's lock, so the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "routine_runs" ADD COLUMN "session_tokens_at_end" bigint;--> statement-breakpoint
ALTER TABLE "routine_runs" ADD CONSTRAINT "routine_runs_end_tokens_check" CHECK ("routine_runs"."session_tokens_at_end" IS NULL OR "routine_runs"."session_tokens_at_end" >= 0);--> statement-breakpoint
RESET lock_timeout;
