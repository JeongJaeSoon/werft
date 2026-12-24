-- migrate:no-transaction
-- A turn may record one more reason the input before it was left out:
-- edited_source. The CHECK only widens: it is dropped and added again NOT
-- VALID in one statement, so no write lands between, then validated in a
-- statement of its own, so no scan holds a write lock. Every statement may
-- run again. An image before this one writes none of the new reason.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "turns" DROP CONSTRAINT IF EXISTS "turns_prepend_skip_reason_check", ADD CONSTRAINT "turns_prepend_skip_reason_check" CHECK ("turns"."prepend_skip_reason" IS NULL OR ("turns"."prepended_turn" IS NOT NULL AND "turns"."prepend_skip_reason" IN ('continuation','deleted_source','unreadable_web_input','emergency_stopped','retry','left_trace','edited_source'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "turns" VALIDATE CONSTRAINT "turns_prepend_skip_reason_check";--> statement-breakpoint
RESET lock_timeout;
