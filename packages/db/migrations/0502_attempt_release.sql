-- migrate:no-transaction
-- The agent release each attempt claimed its session on, beside the model it
-- already records, so a session whose release changes between turns still
-- says which release ran each one. A nullable column with no default, so no
-- row is rewritten and every attempt from before reads null (not known); no
-- foreign key, so the ALTER takes no lock on agent_releases. attempts gains a
-- row at every claim, and its writers would queue behind the ALTER while it
-- waits on another session's lock, so the wait ends, and the migration is
-- run again: every statement may run again. An older image neither reads nor
-- writes the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN IF NOT EXISTS "agent_release_id" text;--> statement-breakpoint
RESET lock_timeout;
