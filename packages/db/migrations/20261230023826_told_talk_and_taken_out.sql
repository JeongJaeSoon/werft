-- Both are null on the rows there are: none was told a talk beside its
-- message, nor names a message taken out. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "session_stops" ADD COLUMN IF NOT EXISTS "taken_out" integer;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN IF NOT EXISTS "talk_before" jsonb;--> statement-breakpoint
RESET lock_timeout;
