ALTER TABLE "agent_mcp_server_settings" ADD COLUMN "ask_tools" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
-- The releases whose own tool blocks this row holds by now.
ALTER TABLE "agent_mcp_server_settings" ADD COLUMN "release_denies_held" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
-- It judged a session's tools over again for the releases that did not, which
-- no release this one upgrades from is. It knows no tool to ask about.
DROP TRIGGER "sessions_workspace_mcp_tool_rules" ON "sessions";--> statement-breakpoint
DROP FUNCTION "sessions_workspace_mcp_tool_rules"();
