-- migrate:no-transaction
-- An agent's budget row always has a cost. One an older release left empty
-- was read as 0 and becomes 0. The CHECK is added NOT VALID first, so no new
-- empty one lands between, then validated in a statement of its own. Every
-- statement may run again. v0.6.19 never writes an agent's row without a
-- cost, so it runs beside this.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "budget_limits" DROP CONSTRAINT IF EXISTS "budget_limits_agent_cost_check", ADD CONSTRAINT "budget_limits_agent_cost_check" CHECK ("budget_limits"."subject" <> 'agent' OR "budget_limits"."cost_usd" IS NOT NULL) NOT VALID;--> statement-breakpoint
UPDATE "budget_limits" SET "cost_usd" = 0 WHERE "subject" = 'agent' AND "cost_usd" IS NULL;--> statement-breakpoint
ALTER TABLE "budget_limits" VALIDATE CONSTRAINT "budget_limits_agent_cost_check";--> statement-breakpoint
RESET lock_timeout;
