-- migrate:no-transaction
-- A session that counts no cost pauses between turns each time it has used
-- another ten million provider tokens (`pause_reason` `heavy_token_use`),
-- counted from `token_pause_base`: the provider tokens it paused at, written
-- as the pause opens. The column's default is a constant, so no row is
-- rewritten; every session counts from zero. The CHECK is dropped and added
-- again NOT VALID in one statement, so no write lands between, then validated
-- in a statement of its own, so no scan holds a write lock. The sessions
-- table's writers would queue behind each ALTER while it waits on another
-- session's lock, so the wait ends, and the migration is run again: every
-- statement may run again. An older image neither writes the value nor
-- reads the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "token_pause_base" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT IF EXISTS "sessions_pause_reason_check", ADD CONSTRAINT "sessions_pause_reason_check" CHECK ("sessions"."pause_reason" IS NULL OR ("sessions"."pause_reason" IN ('awaiting_input', 'emergency_stopped', 'heavy_token_use') AND "sessions"."admission_state" IN ('pausing', 'paused'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "sessions" VALIDATE CONSTRAINT "sessions_pause_reason_check";--> statement-breakpoint
RESET lock_timeout;
