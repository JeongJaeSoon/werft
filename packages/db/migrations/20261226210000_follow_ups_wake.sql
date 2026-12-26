-- migrate:no-transaction
-- Since when a follow-up's time wakes a turn: those already set take the time
-- this runs, so one whose time passed before then is closed, not woken late.
-- And two more reasons one ends for.
--
-- The default is one value for every row there is, so no row is rewritten, and
-- a server of the release before, which names no such column, writes now(). The
-- CHECK only widens: it is dropped and added again NOT VALID in one statement,
-- so no write lands between, then validated in a statement of its own, so no
-- scan holds a write lock. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" ADD COLUMN IF NOT EXISTS "wakes_since" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" DROP CONSTRAINT IF EXISTS "conversation_follow_ups_end_reason_check", ADD CONSTRAINT "conversation_follow_ups_end_reason_check" CHECK ("conversation_follow_ups"."end_reason" IS NULL OR "conversation_follow_ups"."end_reason" IN ('cancelled_by_person','cancelled_by_agent','arming_turn_unfinished','source_deleted','agent_stopped','no_admin','asker_gone','thread_left','channel_unreachable','channel_shared','sharing_unconfirmed','conversation_off','budget_refused','provider_refused','waits_for_person','server_down','thread_quiet','restarted')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" VALIDATE CONSTRAINT "conversation_follow_ups_end_reason_check";--> statement-breakpoint
RESET lock_timeout;
