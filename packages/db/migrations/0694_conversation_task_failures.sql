ALTER TABLE "conversation_turns" ADD COLUMN "task_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN "task_failed_at" timestamp with time zone;