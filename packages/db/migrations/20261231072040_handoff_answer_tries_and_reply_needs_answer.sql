ALTER TABLE "agent_handoffs" ADD COLUMN "answer_tries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN "needs_answer" boolean;