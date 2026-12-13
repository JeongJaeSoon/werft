-- The instruction file's length a release was made with, outside the
-- snapshot and the release id so an older image still reads every row (it
-- does not select the column). Rows made before it stay null. No default,
-- so no row is rewritten; writers of "agent_releases" would queue behind the
-- ALTER while it waits on another session's lock, so the wait ends, and the
-- migration is run again: every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "agent_releases" ADD COLUMN IF NOT EXISTS "instructions_length" integer;--> statement-breakpoint
ALTER TABLE "agent_releases" DROP CONSTRAINT IF EXISTS "agent_releases_instructions_length_check", ADD CONSTRAINT "agent_releases_instructions_length_check" CHECK ("agent_releases"."instructions_length" IS NULL OR "agent_releases"."instructions_length" >= 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_releases" VALIDATE CONSTRAINT "agent_releases_instructions_length_check";--> statement-breakpoint
RESET lock_timeout;
