-- migrate:no-transaction
-- When the egress authorizer first let a call out to an address the workspace
-- allows while the turn was its attempt's open one. One nullable column with
-- no default, so no row is rewritten and every turn from before reads null
-- (nothing recorded). turns is written at every turn, and its writers would
-- queue behind the ALTER while it waits on another transaction's lock, so the
-- wait ends, and the migration is run again: every statement may run again.
-- An older image neither reads nor writes the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN IF NOT EXISTS "forward_allowed_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
