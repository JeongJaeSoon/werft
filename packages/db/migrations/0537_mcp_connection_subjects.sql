-- migrate:no-transaction
-- A server's connection may be an agent's (`agent:<agent id>`) or a
-- person's (`user:<user id>`) as well as the workspace's, ids lower-case.
-- Nothing writes those yet. The CHECK only widens, so no row a release wrote
-- fails it: every release writes 'workspace' only. It is dropped and added
-- again NOT VALID in one statement, so no write lands between, then
-- validated in a statement of its own, so no scan holds a write lock. Every
-- statement may run again. An older image reads only 'workspace' rows.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "workspace_mcp_connections" DROP CONSTRAINT IF EXISTS "workspace_mcp_connections_subject_check", ADD CONSTRAINT "workspace_mcp_connections_subject_check" CHECK ("workspace_mcp_connections"."subject" = 'workspace' OR "workspace_mcp_connections"."subject" ~ '^(agent|user):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') NOT VALID;--> statement-breakpoint
ALTER TABLE "workspace_mcp_connections" VALIDATE CONSTRAINT "workspace_mcp_connections_subject_check";--> statement-breakpoint
RESET lock_timeout;
