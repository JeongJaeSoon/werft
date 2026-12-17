-- migrate:no-transaction
-- The methods an agent's refusals of an address were refused for, copied
-- onto its ask when it asks, as the refused times and turns are. The column
-- is nullable with no default, so no row is rewritten and every ask from
-- before reads null (none kept). Its writers would queue behind the ALTER
-- while it waits on another session's lock, so the wait ends, and the
-- migration is run again: every statement may run again. An older image
-- neither reads nor writes it.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "egress_allow_request_agents" ADD COLUMN IF NOT EXISTS "denied_methods" text[];--> statement-breakpoint
RESET lock_timeout;
