-- When an agent's own first day began and ended, kept after the day so the
-- console can show what it heard. Both are NULL and no row is backfilled:
-- the columns have no default, so the ALTERs touch only the catalog and no
-- row is rewritten.
--
-- Every request reads agents, and those would queue behind an ALTER while it
-- waits, so the wait ends and the migration is run again: every statement may
-- run again. The previous release reads no such column and runs on the
-- migrated database. To go back for good: drop the columns.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "shadow_day_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "shadow_day_ended_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
