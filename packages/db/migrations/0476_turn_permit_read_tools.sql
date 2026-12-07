-- The read tools a conversation turn was let use, by name alone. Added with
-- no default, so every permit from before reads null (not known) rather than
-- none; the default then holds for new permits only. Neither statement
-- rewrites a row. The table's writers would queue behind these while they
-- wait on another session's lock, so the wait ends, and the migration is run
-- again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" ADD COLUMN IF NOT EXISTS "read_tools" text[];--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" ALTER COLUMN "read_tools" SET DEFAULT '{}'::text[];--> statement-breakpoint
RESET lock_timeout;
