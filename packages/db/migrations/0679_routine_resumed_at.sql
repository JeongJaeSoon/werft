-- migrate:no-transaction
-- A look-around routine pauses itself once its people let three runs in a
-- row go by (`paused_reason = 'ignored'`); only a look-around may pause so.
-- A turn back on stamps `resumed_at`, so the count starts again from the
-- runs after it. The column is nullable with no default, so no row is
-- rewritten. The CHECK is dropped and added again NOT VALID in one
-- statement, then validated in a statement of its own, so no scan holds a
-- write lock. The table's writers would queue behind each ALTER while it
-- waits on another session's lock, so the wait ends, and the migration is
-- run again: every statement may run again. An older image writes neither.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN IF NOT EXISTS "resumed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routines" DROP CONSTRAINT IF EXISTS "routines_state_check", ADD CONSTRAINT "routines_state_check" CHECK ("routines"."state" IN ('on','paused','ended','deleted') AND ("routines"."state" = 'paused') = ("routines"."paused_reason" IS NOT NULL) AND ("routines"."paused_reason" IS NULL OR "routines"."paused_reason" IN ('person','misses','ignored')) AND ("routines"."paused_reason" IS DISTINCT FROM 'ignored' OR "routines"."kind" = 'look_around') AND ("routines"."state" = 'deleted') = ("routines"."deleted_at" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "routines" VALIDATE CONSTRAINT "routines_state_check";--> statement-breakpoint
RESET lock_timeout;
