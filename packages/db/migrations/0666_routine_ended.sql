SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "routines" DROP CONSTRAINT "routines_state_check";--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_state_check" CHECK ("routines"."state" IN ('on','paused','ended','deleted') AND ("routines"."state" = 'paused') = ("routines"."paused_reason" IS NOT NULL) AND ("routines"."paused_reason" IS NULL OR "routines"."paused_reason" IN ('person','misses')) AND ("routines"."state" = 'deleted') = ("routines"."deleted_at" IS NOT NULL));--> statement-breakpoint
-- One-time routines whose run is over were left on: their time is taken and no run is open.
UPDATE "routines" SET "state" = 'ended'
WHERE "schedule"->>'kind' = 'once' AND "state" = 'on' AND "next_run_at" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "routine_runs" WHERE "routine_runs"."routine_id" = "routines"."id" AND "routine_runs"."state" = 'open');--> statement-breakpoint
RESET lock_timeout;