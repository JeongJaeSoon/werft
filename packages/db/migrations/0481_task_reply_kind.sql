-- migrate:no-transaction
-- What a reply in a thread of work going on that M1 spoke to asks: btw (By
-- The Way) or tell. A nullable column with no default, so no row is rewritten; an older
-- image never sets it, and its records read as tell. conversation_judgments
-- grows with use, so the constraint is added NOT VALID and validated in a
-- statement of its own, which holds no write lock. The table's writers would
-- queue behind the ALTERs while they wait on another session's lock, so the
-- wait ends, and the migration is run again. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_judgments" ADD COLUMN IF NOT EXISTS "task_reply_kind" text;--> statement-breakpoint
ALTER TABLE "conversation_judgments" DROP CONSTRAINT IF EXISTS "conversation_judgments_task_reply_kind_check", ADD CONSTRAINT "conversation_judgments_task_reply_kind_check" CHECK ("conversation_judgments"."task_reply_kind" IS NULL OR ("conversation_judgments"."task_reply_kind" IN ('btw','tell') AND "conversation_judgments"."grade" = 'm1_to_task' AND "conversation_judgments"."outcome" = 'judged' AND "conversation_judgments"."decision" = 'speak')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_judgments" VALIDATE CONSTRAINT "conversation_judgments_task_reply_kind_check";--> statement-breakpoint
RESET lock_timeout;
