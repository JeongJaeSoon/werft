-- migrate:no-transaction
-- Three more reasons handed-on work ends for. The CHECK only widens: it is
-- dropped and added again NOT VALID in one statement, so no write lands
-- between, then validated in a statement of its own, so no scan holds a write
-- lock. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "agent_handoffs" DROP CONSTRAINT IF EXISTS "agent_handoffs_ended_check", ADD CONSTRAINT "agent_handoffs_ended_check" CHECK (CASE "agent_handoffs"."state"
        WHEN 'ended' THEN "agent_handoffs"."ended_at" IS NOT NULL AND "agent_handoffs"."end_reason" IS NOT NULL
          AND "agent_handoffs"."end_reason" IN ('done', 'declined', 'agent_unavailable', 'agent_paused', 'no_budget', 'asker_gone', 'could_not_start', 'not_answered', 'budget_too_small', 'budget_held', 'session_limit', 'failed', 'stopped', 'giver_stopped', 'source_deleted')
        ELSE num_nonnulls("agent_handoffs"."ended_at", "agent_handoffs"."end_reason", "agent_handoffs"."end_told_at") = 0
      END) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_handoffs" VALIDATE CONSTRAINT "agent_handoffs_ended_check";--> statement-breakpoint
RESET lock_timeout;
