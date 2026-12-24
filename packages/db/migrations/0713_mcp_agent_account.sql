-- migrate:no-transaction
-- Whether an agent admin let MCP calls use the agent's own account: in every
-- public channel (on the agent), in one channel (on its binding; null where no
-- one set it), and when a guest in the channel paused it. A constant default
-- and nullable columns, so no row is rewritten, and every row from before, as
-- every row an older image writes (it never names these columns), reads off
-- and not paused. Both tables are written on every save, and those writers
-- would wait behind the ALTER while it waits on another session's lock, so
-- the wait ends, and the migration is run again: every statement may run
-- again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "agent_account_public_channels" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "surface_bindings" ADD COLUMN IF NOT EXISTS "agent_account" boolean;--> statement-breakpoint
ALTER TABLE "surface_bindings" ADD COLUMN IF NOT EXISTS "agent_account_guest_paused_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
