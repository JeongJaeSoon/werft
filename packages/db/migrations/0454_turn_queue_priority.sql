-- migrate:no-transaction
-- Who waits on a queued conversation turn and who it is for, kept beside the
-- sealed turn so a pick reads them without opening it. A row queued before
-- holds none. conversation_turn_queue grows with use, so the constraint is
-- added NOT VALID and validated in a statement of its own. Every statement
-- may run again.
ALTER TABLE "conversation_turn_queue" ADD COLUMN IF NOT EXISTS "priority_class" text;--> statement-breakpoint
ALTER TABLE "conversation_turn_queue" ADD COLUMN IF NOT EXISTS "requester_kind" text;--> statement-breakpoint
ALTER TABLE "conversation_turn_queue" ADD COLUMN IF NOT EXISTS "requester_id" text;--> statement-breakpoint
ALTER TABLE "conversation_turn_queue" DROP CONSTRAINT IF EXISTS "conversation_turn_queue_priority_check", ADD CONSTRAINT "conversation_turn_queue_priority_check" CHECK (("conversation_turn_queue"."priority_class" IS NULL) = ("conversation_turn_queue"."requester_kind" IS NULL) AND ("conversation_turn_queue"."requester_kind" IS NULL) = ("conversation_turn_queue"."requester_id" IS NULL) AND ("conversation_turn_queue"."priority_class" IS NULL OR "conversation_turn_queue"."priority_class" IN ('called','engaged','overheard'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turn_queue" VALIDATE CONSTRAINT "conversation_turn_queue_priority_check";
