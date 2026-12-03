ALTER TABLE "agent_workspace_mcp_servers" ADD COLUMN "enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- Until now an agent used only the servers it had a row for; from here no row
-- means it uses the server. A pair an agent admin turned off (a
-- set_agent_workspace_mcp receipt with the server in before and not in after)
-- and has no row for now stays off; every other pair is on.
INSERT INTO "agent_workspace_mcp_servers" ("agent_id", "workspace_id", "server_id", "enabled")
SELECT DISTINCT a."id", a."workspace_id", s."id", false
FROM "receipts" r
CROSS JOIN LATERAL jsonb_array_elements(r."result" -> 'before') AS b("server")
JOIN "agents" a ON a."id"::text = r."result" ->> 'agent_id'
JOIN "workspace_mcp_servers" s
  ON s."id"::text = b."server" ->> 'id' AND s."workspace_id" = a."workspace_id"
WHERE r."operation" = 'set_agent_workspace_mcp'
  AND jsonb_typeof(r."result" -> 'before') = 'array'
  AND jsonb_typeof(r."result" -> 'after') = 'array'
  AND NOT (r."result" -> 'after') @> jsonb_build_array(jsonb_build_object('id', b."server" ->> 'id'))
  AND s."deleted_at" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "agent_workspace_mcp_servers" w
    WHERE w."agent_id" = a."id" AND w."server_id" = s."id"
  )
ON CONFLICT DO NOTHING;
