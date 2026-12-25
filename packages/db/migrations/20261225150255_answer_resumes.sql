-- migrate:no-transaction
-- When an answer a judgment decided on is taken for lost, and what became of
-- one that was; and an index to find the answers Slack never confirmed. An
-- image before this one writes neither column, and nothing goes on with the
-- answers it decided on.
--
-- The columns are nullable, so no row is rewritten; the CHECK is added NOT
-- VALID and validated in a statement of its own, and the indexes are built
-- concurrently, so no scan holds a write lock. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_judgments" ADD COLUMN IF NOT EXISTS "answer_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversation_judgments" ADD COLUMN IF NOT EXISTS "answer_resume" text;--> statement-breakpoint
ALTER TABLE "conversation_judgments" DROP CONSTRAINT IF EXISTS "conversation_judgments_answer_resume_check", ADD CONSTRAINT "conversation_judgments_answer_resume_check" CHECK ("conversation_judgments"."answer_resume" IN ('judged_again','too_late','source_deleted','text_gone','sent_again','unconfirmed','stopped')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_judgments" VALIDATE CONSTRAINT "conversation_judgments_answer_resume_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "conversation_judgments_answer_due_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "conversation_judgments_answer_due_idx" ON "conversation_judgments" USING btree ("answer_due_at") WHERE "conversation_judgments"."answer_due_at" IS NOT NULL;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_unsure_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_unsure_idx" ON "slack_outbox" USING btree ("seq") WHERE "slack_outbox"."status" = 'uncertain' AND "slack_outbox"."kind" = 'conversation_reply';--> statement-breakpoint
RESET lock_timeout;
