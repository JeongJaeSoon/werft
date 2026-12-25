-- migrate:no-transaction
-- A wait may be held for its session's limit, or by an emergency stop. The
-- CHECK only widens: dropped
-- and added again NOT VALID in one statement, so no write lands between, then
-- validated in a statement of its own, so no scan holds a write lock. Every
-- statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "agent_waits" DROP CONSTRAINT IF EXISTS "agent_waits_held_reason_check", ADD CONSTRAINT "agent_waits_held_reason_check" CHECK ("agent_waits"."held_reason" IS NULL OR "agent_waits"."held_reason" IN ('same_failure','budget','session_limit','work_stopped','emergency_stopped')) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_waits" VALIDATE CONSTRAINT "agent_waits_held_reason_check";--> statement-breakpoint
RESET lock_timeout;
