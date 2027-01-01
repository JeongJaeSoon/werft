SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "caller_unknown" boolean;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN "caller_unknown" boolean;
