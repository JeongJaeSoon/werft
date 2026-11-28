-- What a workspace MCP server's URL was registered as: public, private, or
-- null for a row from before, which the egress proxy's own lists go on
-- deciding. Expand only: an image from before neither reads nor writes the
-- column, and a row it inserts holds null. The CHECK reads a column just
-- added, null on every row.
ALTER TABLE "workspace_mcp_servers" ADD COLUMN "network" text;--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" ADD CONSTRAINT "workspace_mcp_servers_network_check" CHECK ("workspace_mcp_servers"."network" IN ('public', 'private'));