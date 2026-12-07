-- Until when an M1 judgment waits out the provider's 429, on its batch or on
-- its thread's replies: till then it holds no slot nor the thread's call
-- place. Nullable columns with no default, so no row is rewritten; an older
-- image never sets them and counts its judgments as before. May run again.
ALTER TABLE "conversation_judgments" ADD COLUMN IF NOT EXISTS "waiting_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "judgment_batches" ADD COLUMN IF NOT EXISTS "waiting_until" timestamp with time zone;
