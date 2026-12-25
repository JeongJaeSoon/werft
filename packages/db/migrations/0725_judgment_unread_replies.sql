-- migrate:no-transaction
-- A reply of a thread the agent was called in is answered when no answer of
-- the judgment's model could be read: its record is `failed`, `malformed`, and
-- speaks, with the post it answers. Both CHECKs allow more than before, so
-- every row there passes and an older image's writes do too; each is added NOT
-- VALID and validated in a statement of its own. Answers that could not be
-- read are counted per channel, in a column with a constant default, so no row
-- is rewritten. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_judgments" DROP CONSTRAINT IF EXISTS "conversation_judgments_verdict_check", ADD CONSTRAINT "conversation_judgments_verdict_check" CHECK (CASE "conversation_judgments"."outcome"
        WHEN 'judged' THEN "conversation_judgments"."decision" IN ('speak','quiet') AND ("conversation_judgments"."reason" IN ('not_for_agent','human_conversation','already_handled','out_of_scope','needs_agent','unclear') OR ("conversation_judgments"."decision" = 'quiet' AND "conversation_judgments"."reason" IN ('invalid_target')))
        WHEN 'not_called' THEN "conversation_judgments"."decision" = 'quiet' AND "conversation_judgments"."reason" IN ('budget_refused','concurrency_limited','rate_limited','input_too_large','no_active_release','model_unavailable')
        WHEN 'failed' THEN "conversation_judgments"."reason" IN ('timed_out','unreachable','provider_error','malformed') AND ("conversation_judgments"."decision" = 'quiet' OR ("conversation_judgments"."decision" = 'speak' AND "conversation_judgments"."reason" = 'malformed' AND "conversation_judgments"."grade" IN ('m1', 'm1_engaged')))
        WHEN 'voided' THEN "conversation_judgments"."decision" IS NULL AND "conversation_judgments"."reason" IN ('voided_by_delete','voided_by_edit')
        ELSE "conversation_judgments"."outcome" IS NULL AND "conversation_judgments"."decision" IS NULL AND "conversation_judgments"."reason" IS NULL
      END AND ("conversation_judgments"."outcome" IS NULL) = ("conversation_judgments"."judged_at" IS NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_judgments" VALIDATE CONSTRAINT "conversation_judgments_verdict_check";--> statement-breakpoint
ALTER TABLE "conversation_judgments" DROP CONSTRAINT IF EXISTS "conversation_judgments_answer_check", ADD CONSTRAINT "conversation_judgments_answer_check" CHECK (("conversation_judgments"."target_ts" IS NULL OR ("conversation_judgments"."outcome" IN ('judged', 'failed') AND "conversation_judgments"."decision" = 'speak' AND "conversation_judgments"."target_ts" = ANY("conversation_judgments"."refs")) IS TRUE) AND ("conversation_judgments"."turn_id" IS NULL OR "conversation_judgments"."target_ts" IS NOT NULL) AND ("conversation_judgments"."answer" IS NULL OR ("conversation_judgments"."target_ts" IS NOT NULL AND "conversation_judgments"."answer" IN ('replied','no_reply','no_decision','budget_refused','source_deleted','channel_stopped','not_started')))) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_judgments" VALIDATE CONSTRAINT "conversation_judgments_answer_check";--> statement-breakpoint
ALTER TABLE "judgment_channel_tallies" ADD COLUMN IF NOT EXISTS "malformed_count" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "judgment_channel_tallies" DROP CONSTRAINT IF EXISTS "judgment_channel_tallies_malformed_check", ADD CONSTRAINT "judgment_channel_tallies_malformed_check" CHECK ("judgment_channel_tallies"."malformed_count" >= 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "judgment_channel_tallies" VALIDATE CONSTRAINT "judgment_channel_tallies_malformed_check";--> statement-breakpoint
RESET lock_timeout;
