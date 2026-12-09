-- migrate:no-transaction
-- Why a web input's turn start refused it, kept on the input so a DM read
-- says what became of it rather than what would refuse it now. A nullable
-- column with no default, so no row is rewritten; an older image never sets
-- it, and its inputs read as before, from the agent as it is now.
-- conversation_inputs grows with use, so the constraint is added NOT VALID
-- and validated in a statement of its own, which holds no write lock. The
-- table's writers would queue behind the ALTERs while they wait on another
-- session's lock, so the wait ends, and the migration is run again. Every
-- statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_inputs" ADD COLUMN IF NOT EXISTS "not_started_reason" text;--> statement-breakpoint
ALTER TABLE "conversation_inputs" DROP CONSTRAINT IF EXISTS "conversation_inputs_not_started_reason_check", ADD CONSTRAINT "conversation_inputs_not_started_reason_check" CHECK ("conversation_inputs"."not_started_reason" IS NULL OR ("conversation_inputs"."client_message_id" IS NOT NULL AND "conversation_inputs"."not_started_reason" IN ('agent_deleted','agent_archived','agent_paused','dm_off','rollout_not_on','no_active_release','connection_unavailable','too_long'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_inputs" VALIDATE CONSTRAINT "conversation_inputs_not_started_reason_check";--> statement-breakpoint
RESET lock_timeout;
