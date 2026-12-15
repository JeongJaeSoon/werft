-- migrate:no-transaction
-- A routine's run may wait in its thread's conversation line: a turn of
-- origin routine_run, queued in the scheduled class nobody waits on. Both
-- CHECKs only widen, so no row a release wrote fails them. Each is dropped
-- and added again NOT VALID in one statement, so no write lands between,
-- then validated in a statement of its own, so no scan holds a write lock.
-- Every statement may run again. No release writes these values yet: an
-- image from this release on leaves such a turn to the server, and the pass
-- that queues one comes in the release after.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turns" DROP CONSTRAINT IF EXISTS "conversation_turns_origin_check", ADD CONSTRAINT "conversation_turns_origin_check" CHECK ("conversation_turns"."origin" IN ('web_input','m2','routine_run')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turns" VALIDATE CONSTRAINT "conversation_turns_origin_check";--> statement-breakpoint
ALTER TABLE "conversation_turn_queue" DROP CONSTRAINT IF EXISTS "conversation_turn_queue_priority_check", ADD CONSTRAINT "conversation_turn_queue_priority_check" CHECK (("conversation_turn_queue"."priority_class" IS NULL) = ("conversation_turn_queue"."requester_kind" IS NULL) AND ("conversation_turn_queue"."requester_kind" IS NULL) = ("conversation_turn_queue"."requester_id" IS NULL) AND ("conversation_turn_queue"."priority_class" IS NULL OR "conversation_turn_queue"."priority_class" IN ('called','engaged','overheard','scheduled'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turn_queue" VALIDATE CONSTRAINT "conversation_turn_queue_priority_check";--> statement-breakpoint
RESET lock_timeout;
