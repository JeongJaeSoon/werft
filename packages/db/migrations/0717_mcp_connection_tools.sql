ALTER TABLE "workspace_mcp_connections" ADD COLUMN "tool_list" jsonb;--> statement-breakpoint
-- As before, a session start an earlier control-host writes keeps only the
-- tools the rules allow. A start now lists the tools of the account its calls
-- use, and by the marks of that account's own list: a tool marked read-only to
-- the agent's connection or to that of whoever holds the session stays, where
-- the workspace's list has no such mark.
CREATE OR REPLACE FUNCTION "sessions_workspace_mcp_tool_rules"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  agent_ref uuid;
BEGIN
  IF jsonb_typeof(NEW."workspace_mcp_start" -> 'servers') IS DISTINCT FROM 'array' THEN
    RETURN NEW;
  END IF;
  SELECT r."agent_id" INTO agent_ref FROM "agent_releases" r WHERE r."id" = NEW."agent_release_id";
  NEW."workspace_mcp_start" := jsonb_set(NEW."workspace_mcp_start", '{servers}', (
    SELECT coalesce(jsonb_agg(
      CASE
        WHEN s."id" IS NULL OR jsonb_typeof(e -> 'tools') IS DISTINCT FROM 'array' THEN e
        ELSE jsonb_set(e, '{tools}', (
          SELECT coalesce(jsonb_agg(t ORDER BY o), '[]'::jsonb)
          FROM jsonb_array_elements(e -> 'tools') WITH ORDINALITY AS x(t, o)
          CROSS JOIN LATERAL (
            SELECT CASE
              WHEN jsonb_typeof(t) = 'string'
                AND left(t #>> '{}', length('mcp__' || (e ->> 'name') || '__')) = 'mcp__' || (e ->> 'name') || '__'
              THEN substr(t #>> '{}', length('mcp__' || (e ->> 'name') || '__') + 1)
            END AS "bare"
          ) AS n
          WHERE n."bare" IS NULL OR (
            NOT EXISTS (
              SELECT 1 FROM "agent_workspace_mcp_server_tools" b
              WHERE b."agent_id" = agent_ref
                AND b."server_id" = s."id"
                AND n."bare" = ANY (b."blocked")
            )
            AND CASE
              WHEN (s."tool_choices" -> n."bare") IS NOT NULL THEN (s."tool_choices" ->> n."bare") = 'allow'
              ELSE s."tool_default" = 'allow_all'
                OR (
                  n."bare" = ANY (s."tools_read_only")
                  AND s."tools_hints_read_at" IS NOT NULL
                  AND s."tools_hints_read_at" = s."tools_read_at"
                )
                OR EXISTS (
                  SELECT 1 FROM "workspace_mcp_connections" c
                  WHERE c."server_id" = s."id"
                    AND c."subject" IN ('agent:' || agent_ref::text, 'user:' || NEW."created_by_user_id"::text)
                    AND c."tool_list" -> 'tools' @> jsonb_build_array(jsonb_build_object('name', n."bare", 'readOnly', true))
                )
            END
          )
        ))
      END
      ORDER BY i
    ), '[]'::jsonb)
    FROM jsonb_array_elements(NEW."workspace_mcp_start" -> 'servers') WITH ORDINALITY AS y(e, i)
    LEFT JOIN "workspace_mcp_servers" s
      ON s."id"::text = e ->> 'id' AND s."workspace_id" = NEW."workspace_id"
  ));
  RETURN NEW;
END;
$$;
