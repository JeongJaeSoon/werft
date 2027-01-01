-- A caller limit no longer narrows an agent's MCP servers. An installation
-- where one still does stops here with every one named, and nothing changes.
DO $$
DECLARE
  narrowed text;
BEGIN
  SELECT string_agg(format('- agent "%s" (%s), for %s: only %s',
      coalesce(a."name", 'deleted'), l."agent_id",
      CASE l."target_kind"
        WHEN 'team' THEN format('the team "%s"', t."name")
        WHEN 'channel' THEN 'the channel ' || l."channel_id"
        WHEN 'user' THEN 'the person ' || l."user_id"
        ELSE 'the whole workspace'
      END,
      CASE WHEN cardinality(l."mcp_servers") = 0 THEN 'no MCP server'
        ELSE array_to_string(l."mcp_servers", ', ') END),
    E'\n' ORDER BY a."name", l."agent_id", l."target_kind", t."name", l."channel_id", l."user_id")
  INTO narrowed
  FROM "agent_caller_limits" AS l
  LEFT JOIN "agents" AS a ON a."id" = l."agent_id"
  LEFT JOIN "member_teams" AS t ON t."id" = l."team_id"
  WHERE l."mcp_servers" IS NOT NULL;
  IF narrowed IS NOT NULL THEN
    RAISE EXCEPTION E'caller limits can no longer narrow an agent''s MCP servers (mcp_servers), and these do:\n%\nNothing was changed. Instead, make an agent for each team and turn off the MCP servers it should not use on that agent. Then take mcp_servers out of these rules as the upgrade guide says, and upgrade again.', narrowed;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "agent_caller_limits" ADD CONSTRAINT "agent_caller_limits_mcp_servers_check" CHECK ("agent_caller_limits"."mcp_servers" IS NULL);
