-- Scheduler passes that failed, beside completed and more: the metrics
-- role's scheduler_passes_total{outcome="failed"}. A constant default only
-- touches the catalog, so the one row is not rewritten and the totals so
-- far read zero failures. The pass writing the totals would queue behind the
-- ALTER while it waits on another session's lock, so the wait ends, and the
-- migration is run again.
-- The previous release names its columns on insert and runs on the migrated
-- database. To go back for good: drop the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "scheduler_pass_totals" ADD COLUMN IF NOT EXISTS "failed" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
RESET lock_timeout;
