-- migrate:no-transaction
-- What a turn took along is read by the turn that took it. Built
-- concurrently, and every statement may run again.
DROP INDEX CONCURRENTLY IF EXISTS "turns_taken_along_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "turns_taken_along_idx" ON "turns" USING btree ("session_id","taken_along_by") WHERE "turns"."taken_along_by" IS NOT NULL;
