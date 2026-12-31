-- migrate:no-transaction
-- What put a session away is kept from now on. A row of before has none and is
-- read by `removalCause`, and an older image's writes leave it empty, which the
-- CHECK allows. The CHECK is added NOT VALID, then validated in a statement of
-- its own. The ALTERs would queue writers behind them while they wait on
-- another session's lock, so that wait ends. Every statement may run again
-- after a failure part way.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "session_cleanups" ADD COLUMN IF NOT EXISTS "cause" text;--> statement-breakpoint
ALTER TABLE "session_cleanups" DROP CONSTRAINT IF EXISTS "session_cleanups_cause_check", ADD CONSTRAINT "session_cleanups_cause_check" CHECK ("session_cleanups"."cause" IN ('unused','person_deleted','slack_removed','recorded')) NOT VALID;--> statement-breakpoint
ALTER TABLE "session_cleanups" VALIDATE CONSTRAINT "session_cleanups_cause_check";--> statement-breakpoint
RESET lock_timeout;
