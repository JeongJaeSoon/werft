-- Every wait for a table ends, as what comes after waits behind it.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "builtin_tools" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
-- The releases it ran on before whose own denies of MCP tools hold on.
ALTER TABLE "agents" ADD COLUMN "release_denies_standing" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN "builtin_tools" jsonb;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_builtin_tools_check" CHECK (jsonb_typeof("agents"."builtin_tools") = 'object' AND "agents"."builtin_tools" - ARRAY['shell', 'file_edit', 'web'] = '{}'::jsonb AND coalesce("agents"."builtin_tools" ->> 'shell', 'ask') IN ('ask', 'block') AND coalesce("agents"."builtin_tools" ->> 'file_edit', 'ask') IN ('ask', 'block') AND coalesce("agents"."builtin_tools" ->> 'web', 'ask') IN ('ask', 'block'));--> statement-breakpoint
-- It judged a session's tools over again for the releases that did not, which
-- no release this one upgrades from is. It knows no tool to ask about. Here,
-- once every tool is judged (`mcp_tool_permissions`): no session is read or
-- written while its table is held.
DROP TRIGGER "sessions_workspace_mcp_tool_rules" ON "sessions";--> statement-breakpoint
DROP FUNCTION "sessions_workspace_mcp_tool_rules"();
