-- migrate:no-transaction
-- A harvest reads the revisions its own turn has written, to tell a file
-- that turn hands in again, its answer lost, from one it hands in anew.
-- With no index on a revision's author that reads the whole table, under
-- the folder's lock. Every harvest writes the table and it grows with use,
-- so the index is built CONCURRENTLY. Each statement may run again: a build
-- cut short leaves an invalid index, which the DROP removes before the next
-- try. A control host from before the index runs as it did.
DROP INDEX CONCURRENTLY IF EXISTS "memory_revisions_author_turn_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "memory_revisions_author_turn_idx" ON "memory_revisions" USING btree ("author_session_id","author_turn_id") WHERE "memory_revisions"."author_turn_id" IS NOT NULL;
