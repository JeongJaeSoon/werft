ALTER TABLE "workspace_mcp_connections" ADD COLUMN "seen_tools" jsonb;--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" ADD COLUMN "tools_off" jsonb DEFAULT '{}'::jsonb NOT NULL;