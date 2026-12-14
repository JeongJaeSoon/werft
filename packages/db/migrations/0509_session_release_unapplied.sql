-- migrate:no-transaction
-- The agent release a turn boundary last could not pin a session to, and why,
-- so its thread is told once for that release and not at every turn. Two
-- nullable columns with no default, so no row is rewritten and every session
-- from before reads null (never held back); no foreign key, so the ALTER takes
-- no lock on agent_releases. sessions is written at every turn, and its
-- writers would queue behind the ALTER while it waits on another session's
-- lock, so the wait ends, and the migration is run again: every statement may
-- run again. An older image neither reads nor writes the columns.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "release_unapplied_id" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "release_unapplied_reason" text;--> statement-breakpoint
RESET lock_timeout;
