-- A routine's kind and, for a look-around one, the places it watches. Every
-- row there now is a task routine: the default fills it and the check holds.
--
-- The routine pass reads routines, and it would queue behind the ALTER while
-- it waits, so the wait ends and the migration is run again. The previous
-- release reads no new column and runs on the migrated database. To go back
-- for good: drop the constraint and both columns.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "kind" text DEFAULT 'task' NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "sources" jsonb;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_kind_check" CHECK ("routines"."kind" IN ('task','look_around') AND CASE WHEN "routines"."kind" = 'look_around' THEN "routines"."thread_ts" IS NULL AND "routines"."sources" IS NOT NULL AND CASE WHEN jsonb_typeof("routines"."sources") = 'array' THEN jsonb_array_length("routines"."sources") >= 1 ELSE false END ELSE "routines"."sources" IS NULL END);--> statement-breakpoint
RESET lock_timeout;
