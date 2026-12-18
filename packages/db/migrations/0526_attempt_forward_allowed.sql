-- migrate:no-transaction
-- When the egress authorizer first let a call of the attempt out to an
-- address the workspace allows, a turn open or not. One nullable column with
-- no default, so no row is rewritten and every attempt from before reads null
-- (nothing recorded). attempts is written at every heartbeat, and its writers
-- would queue behind the ALTER while it waits on another transaction's lock,
-- so the wait ends, and the migration is run again: every statement may run
-- again. An older image neither reads nor writes the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN IF NOT EXISTS "forward_allowed_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
