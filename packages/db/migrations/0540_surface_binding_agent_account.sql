-- migrate:no-transaction
-- Whether an agent admin let the channel's MCP calls use the agent's own
-- account, and when a guest in the channel paused it. A constant default and
-- a nullable column, so no row is rewritten, and every row from before, as
-- every row an older image writes (it never names either column), reads off
-- and not paused. surface_bindings is written on every save, invite and stop,
-- and those writers would wait behind the ALTER while it waits on another
-- session's lock, so the wait ends, and the migration is run again: every
-- statement may run again. Nothing reads either column yet.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "surface_bindings" ADD COLUMN IF NOT EXISTS "agent_account" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "surface_bindings" ADD COLUMN IF NOT EXISTS "agent_account_guest_paused_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
