-- A caller limit no longer narrows an agent's MCP servers. An installation
-- where one still does was refused before any migration ran
-- (`narrowedMcpServers`), which names every one.
ALTER TABLE "agent_caller_limits" ADD CONSTRAINT "agent_caller_limits_mcp_servers_check" CHECK ("agent_caller_limits"."mcp_servers" IS NULL);
