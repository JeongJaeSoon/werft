-- migrate:no-transaction
-- An index over the password resets, the receipts a person is told of that
-- "receipts_member_notice_idx" does not hold. It is built concurrently, so
-- receipts are written meanwhile. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "receipts_reset_password_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "receipts_reset_password_idx" ON "receipts" USING btree ("owner_id","created_at") WHERE "receipts"."operation" = 'reset_password';--> statement-breakpoint
RESET lock_timeout;
