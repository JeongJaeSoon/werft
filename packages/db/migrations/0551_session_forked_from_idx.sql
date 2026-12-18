-- migrate:no-transaction
-- The sessions forked from a session, which its detail lists. Almost every
-- session was forked from none, so the partial index holds only the few
-- that were.
--
-- sessions is written on every turn, so the index is built CONCURRENTLY, and
-- a build waiting on another session's lock gives up and the migration is run
-- again. Every statement may run again: a build cut short leaves an invalid
-- index, which the DROP removes before the next try. A control host from
-- before the index never reads it.
SET lock_timeout = '30s';--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "sessions_forked_from_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sessions_forked_from_idx" ON "sessions" USING btree ("forked_from_session_id") WHERE "sessions"."forked_from_session_id" IS NOT NULL;--> statement-breakpoint
RESET lock_timeout;
