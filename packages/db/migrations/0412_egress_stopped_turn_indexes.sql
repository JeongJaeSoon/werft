-- migrate:no-transaction
-- What the egress check reads on every call of an attempt: the turn it was
-- handed last, and whether a person ever asked that turn to stop, settled
-- or not. Both tables only grow, so each index is built CONCURRENTLY, after
-- dropping what a failed build left. Every statement may run again.
DROP INDEX CONCURRENTLY IF EXISTS "control_intents_interrupt_turn_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "control_intents_interrupt_turn_idx" ON "control_intents" USING btree ("target_turn_id") WHERE "control_intents"."kind" = 'interrupt';--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "turns_attempt_sequence_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "turns_attempt_sequence_idx" ON "turns" USING btree ("attempt_id","sequence") WHERE "turns"."attempt_id" IS NOT NULL;
