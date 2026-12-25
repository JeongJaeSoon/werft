-- migrate:no-transaction
-- A post that names other agents or bots alone is kept quiet with no call of
-- the judgment's model: its record is `not_called`, `addressed_to_other_agent`.
-- The CHECK allows one value more than before, so every row there passes and an
-- older image's writes do too; it is added NOT VALID and validated in a
-- statement of its own. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_judgments" DROP CONSTRAINT IF EXISTS "conversation_judgments_verdict_check", ADD CONSTRAINT "conversation_judgments_verdict_check" CHECK (CASE "conversation_judgments"."outcome"
        WHEN 'judged' THEN "conversation_judgments"."decision" IN ('speak','quiet') AND ("conversation_judgments"."reason" IN ('not_for_agent','human_conversation','already_handled','out_of_scope','needs_agent','unclear') OR ("conversation_judgments"."decision" = 'quiet' AND "conversation_judgments"."reason" IN ('invalid_target')))
        WHEN 'not_called' THEN "conversation_judgments"."decision" = 'quiet' AND "conversation_judgments"."reason" IN ('addressed_to_other_agent','budget_refused','concurrency_limited','rate_limited','input_too_large','no_active_release','model_unavailable')
        WHEN 'failed' THEN "conversation_judgments"."reason" IN ('timed_out','unreachable','provider_error','malformed') AND ("conversation_judgments"."decision" = 'quiet' OR ("conversation_judgments"."decision" = 'speak' AND "conversation_judgments"."reason" = 'malformed' AND "conversation_judgments"."grade" IN ('m1', 'm1_engaged')))
        WHEN 'voided' THEN "conversation_judgments"."decision" IS NULL AND "conversation_judgments"."reason" IN ('voided_by_delete','voided_by_edit')
        ELSE "conversation_judgments"."outcome" IS NULL AND "conversation_judgments"."decision" IS NULL AND "conversation_judgments"."reason" IS NULL
      END AND ("conversation_judgments"."outcome" IS NULL) = ("conversation_judgments"."judged_at" IS NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_judgments" VALIDATE CONSTRAINT "conversation_judgments_verdict_check";--> statement-breakpoint
RESET lock_timeout;
