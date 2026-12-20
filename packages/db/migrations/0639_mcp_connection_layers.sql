-- migrate:no-transaction
-- Whose connections a server takes: the workspace's, an agent's, a person's
-- own. Nullable with no default, so no row is rewritten and a row an older
-- image writes passes; null reads as all three. An older image reads only
-- the workspace's connection, which is gone once its layer is turned off.
-- The CHECK is added NOT VALID, then validated in a statement of its own, so
-- no scan holds a write lock. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" ADD COLUMN IF NOT EXISTS "connection_layers" text[];--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" DROP CONSTRAINT IF EXISTS "workspace_mcp_servers_connection_layers_check", ADD CONSTRAINT "workspace_mcp_servers_connection_layers_check" CHECK ("workspace_mcp_servers"."connection_layers" IS NULL OR (cardinality("workspace_mcp_servers"."connection_layers") >= 1 AND "workspace_mcp_servers"."connection_layers" <@ ARRAY['workspace', 'agent', 'user'])) NOT VALID;--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" VALIDATE CONSTRAINT "workspace_mcp_servers_connection_layers_check";--> statement-breakpoint
RESET lock_timeout;
