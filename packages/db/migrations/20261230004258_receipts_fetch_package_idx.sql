-- migrate:no-transaction
-- The package security screen reads the refused downloads alone. Built
-- concurrently, and every statement may run again.
DROP INDEX CONCURRENTLY IF EXISTS "receipts_fetch_package_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "receipts_fetch_package_idx" ON "receipts" USING btree ("owner_id","created_at") WHERE "receipts"."operation" = 'fetch_package';
