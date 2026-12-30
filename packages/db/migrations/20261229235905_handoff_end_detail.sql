-- migrate:no-transaction
-- What handed-on work that a budget ended came to, beside the reason older
-- versions read. The CHECK is added NOT VALID, then validated in a statement
-- of its own, so no scan holds a write lock. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "agent_handoffs" ADD COLUMN IF NOT EXISTS "end_detail" text;--> statement-breakpoint
ALTER TABLE "agent_handoffs" DROP CONSTRAINT IF EXISTS "agent_handoffs_end_detail_check", ADD CONSTRAINT "agent_handoffs_end_detail_check" CHECK ("agent_handoffs"."end_detail" IS NULL OR "agent_handoffs"."end_detail" IN ('budget_too_small', 'budget_held', 'session_limit', 'unknown_price')) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_handoffs" VALIDATE CONSTRAINT "agent_handoffs_end_detail_check";--> statement-breakpoint
RESET lock_timeout;
