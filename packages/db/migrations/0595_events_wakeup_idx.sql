-- migrate:no-transaction
-- A worker writes a system event when its engine sets a wakeup, when one
-- fires and when one goes without firing. Every session list reads them for
-- the latest attempt of each session it shows; with only the attempt's whole
-- history to go by, a session with none (almost all of them) would cost the
-- most. This index holds those notices alone: a few per attempt.
--
-- events is written all the time, so the index is built CONCURRENTLY, and a
-- build waiting on a lock gives up and the migration is run again. Every
-- statement may run again: a build cut short leaves an invalid index, which
-- the DROP removes before the next try. A control host from before the index
-- never reads it.
SET lock_timeout = '30s';--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "events_wakeup_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "events_wakeup_idx" ON "events" USING btree ("session_id","attempt_id","id") WHERE "events"."type" = 'system' AND ("events"."payload" ->> 'subtype') IN ('wakeup_set', 'wakeup_dropped', 'wakeup_fired');--> statement-breakpoint
RESET lock_timeout;
