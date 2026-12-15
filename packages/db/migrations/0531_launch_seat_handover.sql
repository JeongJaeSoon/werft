-- migrate:no-transaction
-- A seat handover's two times on a launch: when the scheduler asked its idle
-- worker to stop its background work so a waiting person gets the slot, and
-- when a poll told the worker so. Nullable columns with no default, so no row
-- is rewritten, and every launch from before reads null: never asked. The
-- scheduler and every worker poll read this table, and would wait behind the
-- ALTER while it waits on another session's lock, so the wait ends, and the
-- migration is run again. The index holds only the launches a handover was
-- told to, and is built concurrently, so no writer waits on it. Every
-- statement may run again: a failure part way leaves the ones before it
-- committed, and the next run starts from the top. An older image neither
-- reads nor writes the columns.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "worker_launches" ADD COLUMN IF NOT EXISTS "handover_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "worker_launches" ADD COLUMN IF NOT EXISTS "handover_told_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "worker_launches_handover_told_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "worker_launches_handover_told_idx" ON "worker_launches" USING btree ("slot_released_at") WHERE "worker_launches"."handover_told_at" IS NOT NULL;
