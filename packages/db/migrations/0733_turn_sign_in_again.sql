-- migrate:no-transaction
-- The MCP servers a turn's person was told under it to sign in to again. One
-- nullable column with no default, so no row is rewritten and every turn from
-- before reads null (told of none). turns is written at every turn, and its
-- writers would queue behind the ALTER while it waits on another
-- transaction's lock, so the wait ends, and the migration is run again: every
-- statement may run again. An older image neither reads nor writes the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN IF NOT EXISTS "sign_in_again" jsonb;--> statement-breakpoint
RESET lock_timeout;
