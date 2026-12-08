-- migrate:no-transaction
-- Refusals now outlive their attempt and go with the workspace's audit
-- retention, so the table grows with use: the retention pass reads it oldest
-- first and a session's record reads one session's rows in time order. The
-- indexes are built CONCURRENTLY. Each statement may run again: a build cut
-- short leaves an invalid index, which the DROP removes before the next try.
-- A control host from before the indexes never reads them.
DROP INDEX CONCURRENTLY IF EXISTS "egress_denials_created_at_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "egress_denials_created_at_idx" ON "egress_denials" USING btree ("created_at");--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "egress_denials_session_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "egress_denials_session_idx" ON "egress_denials" USING btree ("session_id","created_at");
