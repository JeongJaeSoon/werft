-- migrate:no-transaction
-- The digest of the agent's instructions each turn was handed out under, so
-- the next turn can tell whether they changed. One nullable column with no
-- default, so no row is rewritten and every turn from before reads null (none
-- recorded). turns is written at every turn, and its writers would queue
-- behind the ALTER while it waits on another transaction's lock, so the wait
-- ends, and the migration is run again: every statement may run again. An
-- older image neither reads nor writes the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN IF NOT EXISTS "agents_md_digest" text;--> statement-breakpoint
RESET lock_timeout;
