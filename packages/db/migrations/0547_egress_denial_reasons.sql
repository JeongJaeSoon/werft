-- migrate:no-transaction
-- Why a refused request was refused, for one to an address the workspace
-- allows that the proxy read and refused all the same: the reason, the
-- method, and what its path said that an admin can act on (a git fetch).
-- Never the path. All three are nullable with no default, so no row is
-- rewritten; a row from before, and a destination off the lists, reads null.
-- The CHECK is added NOT VALID, then validated in a statement of its own, so
-- no scan holds a write lock. egress_denials gains a row at every refused
-- destination, and its writers would queue behind the ALTER while it waits
-- on another session's lock, so the wait ends, and the migration is run
-- again: every statement may run again. An older image never writes them.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "egress_denials" ADD COLUMN IF NOT EXISTS "reason" text;--> statement-breakpoint
ALTER TABLE "egress_denials" ADD COLUMN IF NOT EXISTS "method" text;--> statement-breakpoint
ALTER TABLE "egress_denials" ADD COLUMN IF NOT EXISTS "hint" text;--> statement-breakpoint
ALTER TABLE "egress_denials" DROP CONSTRAINT IF EXISTS "egress_denials_reason_check", ADD CONSTRAINT "egress_denials_reason_check" CHECK (("egress_denials"."reason" IS NULL OR "egress_denials"."reason" IN ('blocked', 'method', 'path', 'traversal', 'rule_error', 'websocket', 'tls_handshake_failed')) AND ("egress_denials"."method" IS NULL OR "egress_denials"."method" ~ '^[A-Za-z]{1,32}$') AND ("egress_denials"."hint" IS NULL OR "egress_denials"."hint" IN ('git_fetch'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "egress_denials" VALIDATE CONSTRAINT "egress_denials_reason_check";--> statement-breakpoint
RESET lock_timeout;
