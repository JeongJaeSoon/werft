-- migrate:no-transaction
-- One name for one file a folder shows: a file held or deleted by a session
-- keeps its folder but not the name. No row is changed. The old index goes only
-- once the new one stands. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "memory_documents_folder_active_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "memory_documents_folder_active_uniq" ON "memory_documents" USING btree ("folder_id","path") WHERE "memory_documents"."folder_id" IS NOT NULL AND "memory_documents"."state" = 'active';--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "memory_documents_folder_path_uniq";--> statement-breakpoint
RESET lock_timeout;
