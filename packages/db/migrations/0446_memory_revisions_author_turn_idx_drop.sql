-- migrate:no-transaction
-- A harvest no longer reads the revisions its own turn wrote: a request sent
-- again is found in memory_harvest_answers by its own key. Every harvest
-- writes this table, so the index is dropped CONCURRENTLY, which waits for
-- no write. It may run again. A control host from before this migration
-- reads the revisions by their author without the index: slower as the
-- table grows, the same answer.
DROP INDEX CONCURRENTLY IF EXISTS "memory_revisions_author_turn_idx";
