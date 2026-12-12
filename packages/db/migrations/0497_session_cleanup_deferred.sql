-- migrate:no-transaction
-- When and why the cleanup put a deleted session back itself, its restore
-- days out with a decision still open. session_cleanups gains two nullable
-- columns with no default, so no row is rewritten and every row from before
-- reads null (never put off). The check is dropped and added again NOT VALID
-- in one statement, so no write lands between, then validated in a statement
-- of its own, so no scan holds a write lock. The table's writers would queue
-- behind each ALTER while it waits on another session's lock, so the wait
-- ends, and the migration is run again: every statement may run again. An
-- older image neither reads nor writes the columns.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "session_cleanups" ADD COLUMN IF NOT EXISTS "deferred_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "session_cleanups" ADD COLUMN IF NOT EXISTS "deferred_reason" text;--> statement-breakpoint
ALTER TABLE "session_cleanups" DROP CONSTRAINT IF EXISTS "session_cleanups_deferred_check", ADD CONSTRAINT "session_cleanups_deferred_check" CHECK (("session_cleanups"."deferred_at" IS NULL) = ("session_cleanups"."deferred_reason" IS NULL)
        AND ("session_cleanups"."deferred_at" IS NULL OR "session_cleanups"."state" = 'restored')
        AND ("session_cleanups"."deferred_reason" IS NULL
          OR "session_cleanups"."deferred_reason" IN ('push_request_undecided','recovery_required'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "session_cleanups" VALIDATE CONSTRAINT "session_cleanups_deferred_check";--> statement-breakpoint
RESET lock_timeout;
