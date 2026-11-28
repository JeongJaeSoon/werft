-- migrate:no-transaction
ALTER TABLE "conversation_turn_permits" ADD COLUMN IF NOT EXISTS "refused_by" text;--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" DROP CONSTRAINT IF EXISTS "conversation_turn_permits_refused_by_check";--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" ADD CONSTRAINT "conversation_turn_permits_refused_by_check" CHECK ("conversation_turn_permits"."refused_by" IN ('budget','unknown_price_tokens')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" VALIDATE CONSTRAINT "conversation_turn_permits_refused_by_check";
