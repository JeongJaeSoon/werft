-- A budget refusal's reserved cost, beside the refusal, when only the call's
-- reserve took the account over its line. Rows made before it stay null and
-- read as the limit reached, as an older image's writes do. No default, so no
-- row is rewritten; writers of "conversation_turn_permits" would queue behind
-- the ALTER while it waits on another session's lock, so the wait ends, and
-- the migration is run again: every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" ADD COLUMN IF NOT EXISTS "refused_reserve_cost_usd" numeric(14, 6);--> statement-breakpoint
RESET lock_timeout;
