-- A server's tool list is no longer counted: every page is read, and a list
-- whose names and descriptions are more than a session carries, or whose read
-- runs out of time, is marked instead of cut (tools_incomplete: too_large or
-- unfinished), so no session gets part of a server. The tools check drops only
-- its count; a row an earlier release wrote passes the new one as is.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" DROP CONSTRAINT "workspace_mcp_servers_tools_check";--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" ADD COLUMN "tools_incomplete" text;--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" ADD CONSTRAINT "workspace_mcp_servers_tools_incomplete_check" CHECK ("workspace_mcp_servers"."tools_incomplete" IN ('too_large', 'unfinished'));--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" ADD CONSTRAINT "workspace_mcp_servers_tools_check" CHECK (jsonb_typeof("workspace_mcp_servers"."tools") = 'array' AND "workspace_mcp_servers"."tools_skipped" >= 0);--> statement-breakpoint
RESET lock_timeout;
