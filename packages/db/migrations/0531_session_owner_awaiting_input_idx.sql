-- migrate:no-transaction
-- A workspace's sessions paused on a person's answer. The inbox counts every
-- open request: those not yet resolved come from the unresolved requests'
-- partial index, but one held past its expiry is resolved as expired and
-- stays answerable only while its session is paused on it. Without this index
-- that half read every request ever asked; with it, the few sessions paused
-- now, then their requests by session.
--
-- sessions is written on every turn, so the index is built CONCURRENTLY, and
-- a build waiting on another session's lock gives up and the migration is run
-- again. Every statement may run again: a build cut short leaves an invalid
-- index, which the DROP removes before the next try. A control host from
-- before the index never reads it.
SET lock_timeout = '30s';--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "sessions_owner_awaiting_input_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sessions_owner_awaiting_input_idx" ON "sessions" USING btree ("owner_id") WHERE "sessions"."admission_state" = 'paused' AND "sessions"."pause_reason" = 'awaiting_input';--> statement-breakpoint
RESET lock_timeout;
