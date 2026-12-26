-- migrate:no-transaction
-- A session whose idle worker goes without what it could not save keeps the
-- turn it was, and when its thread was told that its saves fail. An older
-- image reads and writes neither. The launches that ended lately get an index,
-- built concurrently, as launches are being recorded; every statement may run
-- again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "unsaved_turn_sequence" integer;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "unsaved_told_at" timestamp with time zone;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "worker_launches_released_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "worker_launches_released_idx" ON "worker_launches" USING btree ("slot_released_at") WHERE "worker_launches"."slot_released_at" IS NOT NULL;--> statement-breakpoint
RESET lock_timeout;
