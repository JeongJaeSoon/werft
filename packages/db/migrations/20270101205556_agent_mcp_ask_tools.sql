-- Every wait for a table ends, as what comes after waits behind it.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "agent_mcp_server_settings" ADD COLUMN "ask_tools" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
-- The releases whose own tool blocks this row holds by now.
ALTER TABLE "agent_mcp_server_settings" ADD COLUMN "release_denies_held" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
-- Of a server blocked whole, the tools a person opened.
ALTER TABLE "agent_mcp_server_settings" ADD COLUMN "only_tools" text[];
