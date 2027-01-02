-- migrate:no-transaction
-- What an agent remembered from a place is no longer looked up by it. Dropped
-- concurrently, and every statement may run again.
DROP INDEX CONCURRENTLY IF EXISTS "memory_index_lines_sources_idx";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "memory_revisions_sources_idx";
