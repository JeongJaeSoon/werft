-- migrate:no-transaction
-- Two more reasons a cut-off turn's input is not put in front of the turn
-- after it: that turn is the platform's own run of the input again
-- (`retry`), or the cut-off turn left a trace of having reached outside, so
-- only a person's [Continue] goes on from it (`left_trace`). The CHECK only
-- widens, so no row a release wrote fails it. It is dropped and added again
-- NOT VALID in one statement, so no write lands between, then validated in a
-- statement of its own, so no scan holds a write lock. Every statement may
-- run again. An older image never writes these values and reads the column
-- only to compare it with NULL.
-- `worker_credentials.start_bound_at`: when a worker's own bind first held
-- its `egress_report` token. A nullable column with no default rewrites no
-- row; an older image never writes it, so its attempts are never run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "turns" DROP CONSTRAINT IF EXISTS "turns_prepend_skip_reason_check", ADD CONSTRAINT "turns_prepend_skip_reason_check" CHECK ("turns"."prepend_skip_reason" IS NULL OR ("turns"."prepended_turn" IS NOT NULL AND "turns"."prepend_skip_reason" IN ('continuation','deleted_source','unreadable_web_input','emergency_stopped','retry','left_trace'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "turns" VALIDATE CONSTRAINT "turns_prepend_skip_reason_check";--> statement-breakpoint
ALTER TABLE "worker_credentials" ADD COLUMN IF NOT EXISTS "start_bound_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
