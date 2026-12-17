-- migrate:no-transaction
-- What keeps an attached personal session's posts to the way it posts now.
-- attempts.relaunch_requested_at: when the attempt's engine was first found
-- to hold what it read at its start past its use; the attempt is handed no
-- next turn, which the next claim's engine runs.
-- thread_personal_sessions.unmarked_attempt_id: the attempt whose engine last
-- listed the post tool with no mark that a person approves each call.
-- Two nullable columns with no default, so no row is rewritten and every row
-- from before reads null (nothing asked, none listed). attempts is written at
-- every heartbeat, and its writers would queue behind the ALTER while it
-- waits on another transaction's lock, so the wait ends, and the migration is
-- run again: every statement may run again. An older image neither reads nor
-- writes either column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN IF NOT EXISTS "relaunch_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "thread_personal_sessions" ADD COLUMN IF NOT EXISTS "unmarked_attempt_id" text;--> statement-breakpoint
RESET lock_timeout;
