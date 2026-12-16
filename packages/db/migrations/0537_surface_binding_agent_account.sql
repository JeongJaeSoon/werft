-- migrate:no-transaction
-- Whether an agent admin let the channel's MCP calls use the agent's own
-- account. A constant default, so no row is rewritten, and every row from
-- before, as every row an older image writes (it never names the column),
-- reads off. surface_bindings is written on every save, invite and stop, and
-- those writers would wait behind the ALTER while it waits on another
-- session's lock, so the wait ends, and the migration is run again: every
-- statement may run again. Nothing reads the column yet.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "surface_bindings" ADD COLUMN IF NOT EXISTS "agent_account" boolean DEFAULT false NOT NULL;--> statement-breakpoint
RESET lock_timeout;
