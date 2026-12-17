-- migrate:no-transaction
-- The fingerprints of the inspected-HTTPS authorities each attempt's claim
-- handed its worker: a staged rotation waits only on an open attempt that
-- was not handed the next authority. The column is nullable with no default,
-- so no attempts row is rewritten and every attempt from before reads null
-- (handed none, trusts none). attempts gains a row at every claim, and its
-- writers would queue behind the ALTER while it waits on another session's
-- lock, so the wait ends, and the migration is run again: every statement
-- may run again. An older image neither reads nor writes it.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN IF NOT EXISTS "egress_ca_fingerprints" text[];--> statement-breakpoint
RESET lock_timeout;
