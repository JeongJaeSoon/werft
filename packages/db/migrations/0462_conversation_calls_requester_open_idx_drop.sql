-- migrate:no-transaction
-- An issue no longer counts a person's calls in progress over every agent,
-- so nothing reads this index. Every conversation call writes the table, so
-- the index is dropped CONCURRENTLY, which waits for no write. It may run
-- again. A control host old enough to count a person's calls counts them
-- without the index: slower as the table grows, the same answer.
DROP INDEX CONCURRENTLY IF EXISTS "conversation_calls_requester_open_idx";
