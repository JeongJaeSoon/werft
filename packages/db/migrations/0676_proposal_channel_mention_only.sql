-- migrate:no-transaction
-- A propose_task decision's effect `channel_mention_only`: posted nothing
-- because the channel no longer hears every message. The CHECK only widens,
-- so no row a release wrote fails it. It is dropped and added again NOT VALID
-- in one statement, so no write lands between, then validated in a statement
-- of its own, so no scan holds a write lock. The table's writers would queue
-- behind the ALTER while it waits on another session's lock, so the wait
-- ends, and the migration is run again: every statement may run again. An
-- older image never writes the value and its API does not know it: go back to
-- one only with no turn holding it.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turns" DROP CONSTRAINT IF EXISTS "conversation_turns_task_check", ADD CONSTRAINT "conversation_turns_task_check" CHECK (("conversation_turns"."task_draft" IS NULL OR "conversation_turns"."decision" IS NOT DISTINCT FROM 'spawn_task' OR "conversation_turns"."decision" IS NOT DISTINCT FROM 'propose_task') AND ("conversation_turns"."routed_session_id" IS NULL OR "conversation_turns"."decision" IS NOT DISTINCT FROM 'route_to_task') AND ("conversation_turns"."task_effect" IS NULL OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'spawn_task' AND "conversation_turns"."task_effect" IN ('opened','refused','failed','voided')) OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'route_to_task' AND "conversation_turns"."task_effect" IN ('routed','refused','failed','voided') AND ("conversation_turns"."task_effect" <> 'routed' OR "conversation_turns"."routed_session_id" IS NOT NULL)) OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'propose_task' AND "conversation_turns"."task_effect" IN ('proposed','open_proposal','open_work','expired_without_new_signal','rollout_not_on','no_thread','channel_mention_only')))) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turns" VALIDATE CONSTRAINT "conversation_turns_task_check";
