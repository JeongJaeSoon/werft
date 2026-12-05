-- migrate:no-transaction
-- Queued turns per owner, an owner's latest launch and when the owner last
-- gave a seat back, which the line reads once it orders by owner. Every
-- input writes turns and every launch writes worker_launches, and both grow
-- with use, so the indexes are built CONCURRENTLY. Each statement may run again: a build cut short leaves an
-- invalid index, which the DROP removes before the next try. A control host
-- from before the indexes never reads them.
DROP INDEX CONCURRENTLY IF EXISTS "turns_queued_owner_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "turns_queued_owner_idx" ON "turns" USING btree ("queue_owner") WHERE "turns"."status" = 'queued';--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "worker_launches_owner_reserved_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "worker_launches_owner_reserved_idx" ON "worker_launches" USING btree ("queue_owner","slot_reserved_at" DESC NULLS LAST);--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "worker_launches_owner_released_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "worker_launches_owner_released_idx" ON "worker_launches" USING btree ("queue_owner","slot_released_at" DESC NULLS LAST);
