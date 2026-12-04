-- Tool rules for workspace MCP servers. A server registered before this keeps
-- every tool allowed, as it was: the column comes in with `allow_all` for the
-- rows there, and only then takes `read_only` as the default for a server
-- registered after. Every statement may run again and changes nothing.
ALTER TABLE "workspace_mcp_servers" ADD COLUMN IF NOT EXISTS "tool_default" text DEFAULT 'allow_all' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" ALTER COLUMN "tool_default" SET DEFAULT 'read_only';--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" ADD COLUMN IF NOT EXISTS "tool_choices" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" ADD COLUMN IF NOT EXISTS "tools_read_only" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" ADD COLUMN IF NOT EXISTS "tools_hints_read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" DROP CONSTRAINT IF EXISTS "workspace_mcp_servers_tool_default_check", ADD CONSTRAINT "workspace_mcp_servers_tool_default_check" CHECK ("workspace_mcp_servers"."tool_default" IN ('allow_all', 'read_only'));--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" DROP CONSTRAINT IF EXISTS "workspace_mcp_servers_tool_choices_check", ADD CONSTRAINT "workspace_mcp_servers_tool_choices_check" CHECK (jsonb_typeof("workspace_mcp_servers"."tool_choices") = 'object');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_workspace_mcp_server_tools" (
	"agent_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"server_id" uuid NOT NULL,
	"blocked" text[] DEFAULT '{}' NOT NULL,
	"changed_by_user_id" uuid,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_workspace_mcp_server_tools_agent_id_server_id_pk" PRIMARY KEY("agent_id","server_id")
);
--> statement-breakpoint
ALTER TABLE "agent_workspace_mcp_server_tools" DROP CONSTRAINT IF EXISTS "agent_workspace_mcp_server_tools_agent_fk", ADD CONSTRAINT "agent_workspace_mcp_server_tools_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_workspace_mcp_server_tools" DROP CONSTRAINT IF EXISTS "agent_workspace_mcp_server_tools_server_fk", ADD CONSTRAINT "agent_workspace_mcp_server_tools_server_fk" FOREIGN KEY ("workspace_id","server_id") REFERENCES "public"."workspace_mcp_servers"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_workspace_mcp_server_tools_server_idx" ON "agent_workspace_mcp_server_tools" USING btree ("server_id");--> statement-breakpoint
-- A control-host from before these rules (one still running in the gap before
-- the apps move to this image, or again after a rollback) starts a session
-- with every stored tool of a server, and its egress lets a session call what
-- its snapshot names. Each session's snapshot now loses, as it is written,
-- the tools the rules block for its agent, so that control-host neither lists
-- nor calls them. A snapshot this release wrote is left as it is. A rule
-- changed after the session started reaches that control-host's sessions
-- only from their next start.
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
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "sessions_workspace_mcp_tool_rules" ON "sessions";--> statement-breakpoint
CREATE TRIGGER "sessions_workspace_mcp_tool_rules" BEFORE INSERT OR UPDATE OF "workspace_mcp_start" ON "sessions" FOR EACH ROW WHEN (NEW."workspace_mcp_start" IS NOT NULL) EXECUTE FUNCTION "sessions_workspace_mcp_tool_rules"();
