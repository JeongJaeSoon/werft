-- Each MCP tool has one value, allow, ask or block, of the workspace and of
-- the agent, and the stricter holds. What a server's default let through is
-- written out by tool, and what an agent's settings file said of its tools
-- moves to the agent's own row. Every tool of every list and of every agent
-- is then judged again: one that was blocked and would open stops the upgrade
-- with no tool's value changed.
SET lock_timeout = '30s';--> statement-breakpoint
LOCK TABLE "workspace_mcp_servers", "workspace_mcp_connections", "agent_mcp_server_settings" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
-- The tools a server lists to each of its connections, and what the
-- workspace's rules make of them: 0 blocked, 1 asked about, 2 allowed.
CREATE TEMP VIEW "mcp_listed_tools" AS
SELECT s."id" AS "server_id", s."workspace_id", l."subject", l."tool", l."reads", l."off",
  CASE
    WHEN l."off" THEN 0
    WHEN s."tool_choices" ->> l."tool" = 'allow' THEN 2
    WHEN s."tool_choices" ->> l."tool" = 'ask' THEN 1
    WHEN s."tool_choices" ? l."tool" THEN 0
    WHEN s."tool_default" = 'allow_all' OR l."reads" THEN 2
    ELSE 0
  END AS "value"
FROM "workspace_mcp_servers" AS s
CROSS JOIN LATERAL (
  SELECT 'workspace' AS "subject", t ->> 'name' AS "tool",
    coalesce(s."tools_hints_read_at" = s."tools_read_at" AND t ->> 'name' = ANY (s."tools_read_only"), false) AS "reads",
    s."tools_off" ? (t ->> 'name') AS "off"
  FROM jsonb_array_elements(s."tools") AS t
  UNION ALL
  SELECT c."subject", t ->> 'name',
    coalesce((t ->> 'readOnly')::boolean, false),
    (s."tools_off" ? (t ->> 'name') AND NOT coalesce(c."tool_list" -> 'on' ? (t ->> 'name'), false))
      OR coalesce(c."tool_list" -> 'off' ? (t ->> 'name'), false)
  FROM "workspace_mcp_connections" AS c
  CROSS JOIN LATERAL jsonb_array_elements(c."tool_list" -> 'tools') AS t
  WHERE c."server_id" = s."id" AND c."tool_list" IS NOT NULL
) AS l
WHERE s."deleted_at" IS NULL;--> statement-breakpoint
-- What the settings file an agent runs on says of its tools; `*` is every
-- tool of the server.
CREATE TEMP TABLE "mcp_file_rules" ON COMMIT DROP AS
SELECT a."id" AS "agent_id", a."workspace_id", r."id" AS "release_id", s."id" AS "server_id",
  substr(said."name", length('mcp__' || s."name" || '__') + 1) AS "tool", said."value"
FROM "agents" AS a
JOIN "agent_releases" AS r ON r."agent_id" = a."id" AND r."id" = a."active_release_id"
CROSS JOIN LATERAL (
  SELECT p."key" AS "name", p."value"
  FROM jsonb_each_text(CASE WHEN jsonb_typeof(r."policy_pins" #> '{tools,per_tool}') = 'object'
    THEN r."policy_pins" #> '{tools,per_tool}' ELSE '{}' END) AS p
  UNION
  SELECT d."name", 'deny'
  FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(r."runtime_config_snapshot" -> 'mcp_deny') = 'array'
    THEN r."runtime_config_snapshot" -> 'mcp_deny' ELSE '[]' END) AS d("name")
) AS said
JOIN "workspace_mcp_servers" AS s ON s."workspace_id" = a."workspace_id" AND s."deleted_at" IS NULL
  AND starts_with(said."name", 'mcp__' || s."name" || '__')
  AND length(said."name") > length('mcp__' || s."name" || '__')
WHERE said."value" IN ('ask', 'deny');--> statement-breakpoint
-- What each agent makes of the tools, by its own row alone.
CREATE TEMP VIEW "mcp_agent_tools" AS
SELECT a."id" AS "agent_id", n."server_id", n."tool",
  CASE
    WHEN m."state" = 'off' THEN 0
    WHEN n."tool" = ANY (m."ask_tools") THEN 1
    WHEN n."tool" = ANY (m."blocked_tools") THEN 0
    ELSE 2
  END AS "value"
FROM (
  SELECT "server_id", "workspace_id", "tool" FROM "mcp_listed_tools"
  UNION
  SELECT "server_id", "workspace_id", "tool" FROM "mcp_file_rules"
) AS n
JOIN "agents" AS a ON a."workspace_id" = n."workspace_id"
LEFT JOIN "agent_mcp_server_settings" AS m ON m."agent_id" = a."id" AND m."server_id" = n."server_id";--> statement-breakpoint
CREATE TEMP TABLE "mcp_listed_tools_before" ON COMMIT DROP AS
SELECT "server_id", "subject", "tool", "value" FROM "mcp_listed_tools";--> statement-breakpoint
CREATE TEMP TABLE "mcp_agent_tools_before" ON COMMIT DROP AS
SELECT t."agent_id", t."server_id", t."tool",
  CASE WHEN EXISTS (
    SELECT 1 FROM "mcp_file_rules" AS f
    WHERE f."agent_id" = t."agent_id" AND f."server_id" = t."server_id"
      AND f."value" = 'deny' AND f."tool" IN (t."tool", '*')
  ) THEN 0 ELSE t."value" END AS "value"
FROM "mcp_agent_tools" AS t;--> statement-breakpoint
-- An owner sees no list of a person's own, so no word is written of a tool
-- that is in one alone. Google Drive keeps its start: its url says so.
UPDATE "workspace_mcp_servers" AS s
SET "tool_choices" = (
  SELECT jsonb_object_agg(l."tool", 'allow')
  FROM "mcp_listed_tools" AS l
  WHERE l."server_id" = s."id" AND l."subject" NOT LIKE 'user:%' AND l."value" = 2
) || s."tool_choices"
WHERE s."tool_default" = 'allow_all' AND s."deleted_at" IS NULL
  AND s."url" <> 'https://drivemcp.googleapis.com/mcp/v1'
  AND EXISTS (
    SELECT 1 FROM "mcp_listed_tools" AS l
    WHERE l."server_id" = s."id" AND l."subject" NOT LIKE 'user:%' AND l."value" = 2
  );--> statement-breakpoint
-- A server where the default is all that lets a person's own tool through
-- keeps it.
UPDATE "workspace_mcp_servers" AS s
SET "tool_default" = 'read_only'
WHERE s."tool_default" = 'allow_all' AND s."deleted_at" IS NULL
  AND s."url" <> 'https://drivemcp.googleapis.com/mcp/v1'
  AND NOT EXISTS (
    SELECT 1 FROM "mcp_listed_tools" AS l
    WHERE l."server_id" = s."id" AND NOT l."reads" AND NOT s."tool_choices" ? l."tool"
      AND l."subject" LIKE 'user:%'
  );--> statement-breakpoint
INSERT INTO "agent_mcp_server_settings" AS m ("agent_id", "workspace_id", "server_id", "state", "state_at", "release_denies_held", "blocked_tools", "ask_tools", "blocked_at")
SELECT f."agent_id", f."workspace_id", f."server_id",
  CASE WHEN bool_or(f."tool" = '*' AND f."value" = 'deny') THEN 'off' END,
  CASE WHEN bool_or(f."tool" = '*' AND f."value" = 'deny') THEN now() END,
  array_agg(DISTINCT f."release_id"),
  coalesce(array_agg(DISTINCT f."tool" ORDER BY f."tool") FILTER (WHERE f."tool" <> '*'), '{}'),
  coalesce(array_agg(DISTINCT f."tool" ORDER BY f."tool") FILTER (WHERE f."tool" <> '*' AND f."value" = 'ask' AND NOT EXISTS (
    SELECT 1 FROM "mcp_file_rules" AS d
    WHERE d."agent_id" = f."agent_id" AND d."server_id" = f."server_id" AND d."tool" = f."tool" AND d."value" = 'deny'
  )), '{}'),
  CASE WHEN bool_or(f."tool" <> '*') THEN now() END
FROM "mcp_file_rules" AS f
GROUP BY f."agent_id", f."workspace_id", f."server_id"
ON CONFLICT ("agent_id", "server_id") DO UPDATE SET
  "state" = coalesce(excluded."state", m."state"),
  "state_by_user_id" = CASE WHEN excluded."state" IS NULL OR m."state" = 'off' THEN m."state_by_user_id" END,
  "state_at" = CASE WHEN excluded."state" IS NULL OR m."state" = 'off' THEN m."state_at" ELSE excluded."state_at" END,
  "release_denies_held" = excluded."release_denies_held",
  "blocked_tools" = ARRAY(SELECT DISTINCT t FROM unnest(m."blocked_tools" || excluded."blocked_tools") AS t ORDER BY t),
  "ask_tools" = ARRAY(
    SELECT DISTINCT t FROM unnest(m."ask_tools" || excluded."ask_tools") AS t
    WHERE (t = ANY (m."ask_tools") OR NOT t = ANY (m."blocked_tools"))
      AND (t = ANY (excluded."ask_tools") OR NOT t = ANY (excluded."blocked_tools"))
    ORDER BY t
  ),
  "blocked_at" = coalesce(excluded."blocked_at", m."blocked_at");--> statement-breakpoint
-- An agent may call a tool as the stricter of the two sides says, so nothing
-- opens when neither side does.
DO $$
DECLARE
  opened bigint;
  named text;
BEGIN
  CREATE TEMP TABLE "mcp_tools_opened" ON COMMIT DROP AS
  SELECT s."name" AS "server", split_part(now_."subject", ':', 1) AS "whose", now_."tool"
  FROM "mcp_listed_tools" AS now_
  JOIN "mcp_listed_tools_before" AS was USING ("server_id", "subject", "tool")
  JOIN "workspace_mcp_servers" AS s ON s."id" = now_."server_id"
  WHERE was."value" = 0 AND now_."value" > 0
  UNION ALL
  SELECT s."name", 'the agent ' || t."agent_id", t."tool"
  FROM "mcp_agent_tools" AS t
  JOIN "mcp_agent_tools_before" AS was USING ("agent_id", "server_id", "tool")
  JOIN "workspace_mcp_servers" AS s ON s."id" = t."server_id"
  WHERE was."value" = 0 AND t."value" > 0;
  SELECT count(*) INTO opened FROM "mcp_tools_opened";
  IF opened > 0 THEN
    -- A person's own list is theirs alone to read.
    SELECT string_agg(DISTINCT format('- %s of %s, for %s',
        CASE WHEN "whose" = 'user' THEN 'a tool' ELSE "tool" END, "server",
        CASE "whose" WHEN 'workspace' THEN 'the workspace''s connection'
          WHEN 'agent' THEN 'an agent''s connection'
          WHEN 'user' THEN 'a person''s connection' ELSE "whose" END), E'\n')
    INTO named
    FROM (SELECT * FROM "mcp_tools_opened" ORDER BY 1, 2, 3 LIMIT 50) AS first;
    RAISE EXCEPTION E'% blocked MCP tools would open; no tool was changed:\n%', opened, named;
  END IF;
END $$;--> statement-breakpoint
DROP VIEW "mcp_agent_tools";--> statement-breakpoint
DROP VIEW "mcp_listed_tools";--> statement-breakpoint
RESET lock_timeout;
