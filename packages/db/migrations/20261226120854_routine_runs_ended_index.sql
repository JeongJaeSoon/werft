-- migrate:no-transaction
-- The runs that ended lately, which each pass looks for what is still to be
-- judged or told of. Built concurrently, and every statement may run again.
DROP INDEX CONCURRENTLY IF EXISTS "routine_runs_ended_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "routine_runs_ended_idx" ON "routine_runs" USING btree ("ended_at");
