-- A block of an agent's MCP tool is on the agent's row by the tool's name from
-- the moment there is a server, and a name, to put there. An earlier release
-- reads nothing else, and may be the one that registers the server or reads
-- its list, so the database writes it, in that same write: with no block
-- written, neither is the name.
--
-- All of this goes with "agent_workspace_mcp_server_tools", where the earlier
-- releases read the blocks.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
-- What an agent's settings deny, those it is on and those it was on before
-- ("release_denies_standing"), goes to its row of each server there is: of one
-- server, or of one agent. Settings the row holds already say nothing more of
-- it, as a person may have chosen otherwise since.
CREATE FUNCTION "agent_mcp_blocks_from_releases"("of_workspace" uuid, "of_agent" uuid, "of_server" uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  -- As every list is stored: the server first, then the agents' rows of it.
  PERFORM 1 FROM "workspace_mcp_servers" AS s
  WHERE s."workspace_id" = "of_workspace" AND s."deleted_at" IS NULL
    AND ("of_server" IS NULL OR s."id" = "of_server")
  ORDER BY s."id" FOR SHARE;
  WITH said AS (
    SELECT a."id" AS "agent_id", r."id" AS "release_id", d."name"
    FROM "agents" AS a
    JOIN "agent_releases" AS r ON r."agent_id" = a."id"
      AND (r."id" = a."active_release_id" OR r."id" = ANY (a."release_denies_standing"))
    CROSS JOIN LATERAL (
      SELECT p."key" AS "name"
      FROM jsonb_each_text(CASE WHEN jsonb_typeof(r."policy_pins" #> '{tools,per_tool}') = 'object'
        THEN r."policy_pins" #> '{tools,per_tool}' ELSE '{}' END) AS p
      WHERE p."value" = 'deny' AND starts_with(p."key", 'mcp__')
      UNION
      SELECT m."name"
      FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(r."runtime_config_snapshot" -> 'mcp_deny') = 'array'
        THEN r."runtime_config_snapshot" -> 'mcp_deny' ELSE '[]' END) AS m("name")
    ) AS d
    WHERE a."workspace_id" = "of_workspace" AND ("of_agent" IS NULL OR a."id" = "of_agent")
  ), denied AS (
    SELECT said."agent_id", s."id" AS "server_id",
      array_agg(DISTINCT said."release_id") AS "releases",
      array_agg(DISTINCT substr(said."name", length('mcp__' || s."name" || '__') + 1)) AS "tools"
    FROM said
    JOIN "workspace_mcp_servers" AS s ON s."workspace_id" = "of_workspace" AND s."deleted_at" IS NULL
      AND ("of_server" IS NULL OR s."id" = "of_server")
      AND starts_with(said."name", 'mcp__' || s."name" || '__')
      AND length(said."name") > length('mcp__' || s."name" || '__')
    WHERE NOT EXISTS (
      SELECT 1 FROM "agent_mcp_server_settings" AS m
      WHERE m."agent_id" = said."agent_id" AND m."server_id" = s."id"
        AND said."release_id" = ANY (m."release_denies_held"))
    GROUP BY said."agent_id", s."id"
  ), kept AS (
    INSERT INTO "agent_mcp_server_settings" AS m ("agent_id", "workspace_id", "server_id", "blocked_tools", "only_tools", "release_denies_held", "blocked_at")
    SELECT d."agent_id", "of_workspace", d."server_id",
      ARRAY(
        SELECT t FROM unnest(d."tools") AS t WHERE t <> '*'
        UNION
        SELECT l FROM unnest("workspace_mcp_listed_names"(d."server_id")) AS l WHERE '*' = ANY (d."tools")
        ORDER BY 1),
      CASE WHEN '*' = ANY (d."tools") THEN '{}'::text[] END, d."releases", now()
    FROM denied AS d
    ORDER BY d."agent_id", d."server_id"
    ON CONFLICT ("agent_id", "server_id") DO UPDATE SET
      "blocked_tools" = ARRAY(SELECT DISTINCT t FROM unnest(m."blocked_tools" || excluded."blocked_tools") AS t ORDER BY t),
      "ask_tools" = ARRAY(SELECT t FROM unnest(m."ask_tools") AS t WHERE NOT t = ANY (excluded."blocked_tools") ORDER BY t),
      "only_tools" = coalesce(excluded."only_tools", m."only_tools"),
      "release_denies_held" = m."release_denies_held" || excluded."release_denies_held",
      "blocked_at" = excluded."blocked_at"
    RETURNING m."agent_id", m."workspace_id", m."server_id", m."blocked_tools", m."blocked_by_user_id", m."blocked_at"
  )
  INSERT INTO "agent_workspace_mcp_server_tools" AS o ("agent_id", "workspace_id", "server_id", "blocked", "changed_by_user_id", "changed_at")
  SELECT k."agent_id", k."workspace_id", k."server_id", k."blocked_tools", k."blocked_by_user_id", k."blocked_at"
  FROM kept AS k
  ON CONFLICT ("agent_id", "server_id") DO UPDATE SET
    "blocked" = excluded."blocked", "changed_by_user_id" = excluded."changed_by_user_id", "changed_at" = excluded."changed_at";
END $$;--> statement-breakpoint
-- Every tool the server lists, to any of its connections.
CREATE FUNCTION "workspace_mcp_listed_names"("of_server" uuid) RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT ARRAY(
    SELECT t ->> 'name' FROM "workspace_mcp_servers" AS s
    CROSS JOIN LATERAL jsonb_array_elements(s."tools") AS t WHERE s."id" = "of_server"
    UNION
    SELECT t ->> 'name' FROM "workspace_mcp_connections" AS c
    CROSS JOIN LATERAL jsonb_array_elements(c."tool_list" -> 'tools') AS t
    WHERE c."server_id" = "of_server" AND c."tool_list" IS NOT NULL
    ORDER BY 1)
$$;--> statement-breakpoint
-- Of an agent that may use a few tools of a server and no other, each name
-- the server comes to list is blocked. A list with no new name writes nothing.
CREATE FUNCTION "agent_mcp_blocks_from_list"("of_server" uuid, "listed" jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  "names" text[] := ARRAY(SELECT DISTINCT t ->> 'name' FROM jsonb_array_elements("listed") AS t);
BEGIN
  WITH held AS MATERIALIZED (
    SELECT m."agent_id" FROM "agent_mcp_server_settings" AS m
    WHERE m."server_id" = "of_server" AND m."only_tools" IS NOT NULL
      AND NOT "names" <@ (m."blocked_tools" || m."only_tools")
    ORDER BY m."agent_id" FOR NO KEY UPDATE
  ), kept AS (
    UPDATE "agent_mcp_server_settings" AS m
    SET "blocked_tools" = ARRAY(
        SELECT t FROM unnest(m."blocked_tools") AS t
        UNION
        SELECT n FROM unnest("names") AS n WHERE NOT n = ANY (m."only_tools")
        ORDER BY 1),
      "blocked_at" = coalesce(m."blocked_at", now())
    FROM held WHERE m."agent_id" = held."agent_id" AND m."server_id" = "of_server"
    RETURNING m."agent_id", m."workspace_id", m."server_id", m."blocked_tools", m."blocked_by_user_id", m."blocked_at"
  )
  INSERT INTO "agent_workspace_mcp_server_tools" AS o ("agent_id", "workspace_id", "server_id", "blocked", "changed_by_user_id", "changed_at")
  SELECT k."agent_id", k."workspace_id", k."server_id", k."blocked_tools", k."blocked_by_user_id", k."blocked_at"
  FROM kept AS k
  ON CONFLICT ("agent_id", "server_id") DO UPDATE SET
    "blocked" = excluded."blocked", "changed_by_user_id" = excluded."changed_by_user_id", "changed_at" = excluded."changed_at";
END $$;--> statement-breakpoint
CREATE FUNCTION "agents_keep_mcp_blocks"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "agent_mcp_blocks_from_releases"(NEW."workspace_id", NEW."id", NULL);
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION "workspace_mcp_servers_keep_blocks"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM "agent_mcp_blocks_from_releases"(NEW."workspace_id", NULL, NEW."id");
  ELSE
    PERFORM "agent_mcp_blocks_from_list"(NEW."id", NEW."tools");
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION "workspace_mcp_connections_keep_blocks"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "agent_mcp_blocks_from_list"(NEW."server_id", NEW."tool_list" -> 'tools');
  RETURN NULL;
END $$;--> statement-breakpoint
-- This release alone writes the column, as an agent leaves settings that deny
-- a tool: an earlier one's own change of settings is left as it is made.
CREATE TRIGGER "agents_keep_mcp_blocks" AFTER UPDATE OF "release_denies_standing" ON "agents" FOR EACH ROW WHEN (OLD."release_denies_standing" IS DISTINCT FROM NEW."release_denies_standing") EXECUTE FUNCTION "agents_keep_mcp_blocks"();--> statement-breakpoint
CREATE TRIGGER "workspace_mcp_servers_keep_blocks_insert" AFTER INSERT ON "workspace_mcp_servers" FOR EACH ROW EXECUTE FUNCTION "workspace_mcp_servers_keep_blocks"();--> statement-breakpoint
CREATE TRIGGER "workspace_mcp_servers_keep_blocks_update" AFTER UPDATE OF "tools" ON "workspace_mcp_servers" FOR EACH ROW WHEN (OLD."tools" IS DISTINCT FROM NEW."tools") EXECUTE FUNCTION "workspace_mcp_servers_keep_blocks"();--> statement-breakpoint
CREATE TRIGGER "workspace_mcp_connections_keep_blocks" AFTER INSERT OR UPDATE OF "tool_list" ON "workspace_mcp_connections" FOR EACH ROW WHEN (NEW."tool_list" IS NOT NULL) EXECUTE FUNCTION "workspace_mcp_connections_keep_blocks"();--> statement-breakpoint
-- As before, and what an earlier release's write says nothing of stays: which
-- settings the row holds the denies of, and the few tools that are all the
-- agent may use. A tool a person opened there is one of those from then on.
--
-- Such an agent has a row there with nothing blocked too: a list adds to it
-- with the server held, and a new row would wait for the agent's, which a save
-- holds as it waits for the server. So is the server taken before the rows.
CREATE OR REPLACE FUNCTION "agent_mcp_server_settings_from_old"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  pair record;
  turned_on record;
  turned_off record;
  tools record;
  was record;
BEGIN
  IF TG_OP = 'DELETE' THEN pair := OLD; ELSE pair := NEW; END IF;
  PERFORM 1 FROM "workspace_mcp_servers" WHERE "id" = pair."server_id" FOR SHARE;
  SELECT * INTO turned_on FROM "agent_workspace_mcp_servers"
    WHERE "agent_id" = pair."agent_id" AND "server_id" = pair."server_id";
  SELECT * INTO turned_off FROM "agent_workspace_mcp_servers_off"
    WHERE "agent_id" = pair."agent_id" AND "server_id" = pair."server_id";
  SELECT * INTO tools FROM "agent_workspace_mcp_server_tools"
    WHERE "agent_id" = pair."agent_id" AND "server_id" = pair."server_id";
  DELETE FROM "agent_mcp_server_settings"
    WHERE "agent_id" = pair."agent_id" AND "server_id" = pair."server_id"
    RETURNING * INTO was;
  IF turned_on."agent_id" IS NULL AND turned_off."agent_id" IS NULL AND tools."agent_id" IS NULL
    AND was."only_tools" IS NULL AND coalesce(was."release_denies_held", '{}') = '{}' THEN
    RETURN NULL;
  END IF;
  INSERT INTO "agent_mcp_server_settings" ("agent_id", "workspace_id", "server_id", "state", "state_by_user_id", "state_at", "blocked_tools", "blocked_by_user_id", "blocked_at", "only_tools", "release_denies_held")
  VALUES (pair."agent_id", pair."workspace_id", pair."server_id",
    CASE WHEN turned_off."agent_id" IS NOT NULL THEN 'off' WHEN turned_on."agent_id" IS NOT NULL THEN 'on' END,
    CASE WHEN turned_off."agent_id" IS NOT NULL THEN turned_off."turned_off_by_user_id" ELSE turned_on."added_by_user_id" END,
    CASE WHEN turned_off."agent_id" IS NOT NULL THEN turned_off."turned_off_at" ELSE turned_on."added_at" END,
    COALESCE(tools."blocked", '{}'), tools."changed_by_user_id", tools."changed_at",
    CASE WHEN was."only_tools" IS NOT NULL THEN ARRAY(
      SELECT t FROM unnest(was."only_tools") AS t
      UNION
      SELECT t FROM unnest(was."blocked_tools") AS t
      EXCEPT
      SELECT t FROM unnest(tools."blocked") AS t
      ORDER BY 1) END,
    COALESCE(was."release_denies_held", '{}'));
  IF was."only_tools" IS NOT NULL AND tools."agent_id" IS NULL THEN
    INSERT INTO "agent_workspace_mcp_server_tools" ("agent_id", "workspace_id", "server_id")
    VALUES (pair."agent_id", pair."workspace_id", pair."server_id")
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "agent_mcp_server_settings_to_old"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  pair record;
BEGIN
  IF TG_OP = 'DELETE' THEN pair := OLD; ELSE pair := NEW; END IF;
  IF TG_OP = 'DELETE' OR pair."state" IS DISTINCT FROM 'on' THEN
    DELETE FROM "agent_workspace_mcp_servers"
      WHERE "agent_id" = pair."agent_id" AND "server_id" = pair."server_id";
  ELSE
    INSERT INTO "agent_workspace_mcp_servers" ("agent_id", "workspace_id", "server_id", "added_by_user_id", "added_at")
      VALUES (pair."agent_id", pair."workspace_id", pair."server_id", pair."state_by_user_id", pair."state_at")
      ON CONFLICT DO NOTHING;
  END IF;
  IF TG_OP = 'DELETE' OR pair."state" IS DISTINCT FROM 'off' THEN
    DELETE FROM "agent_workspace_mcp_servers_off"
      WHERE "agent_id" = pair."agent_id" AND "server_id" = pair."server_id";
  ELSE
    INSERT INTO "agent_workspace_mcp_servers_off" ("agent_id", "workspace_id", "server_id", "turned_off_by_user_id", "turned_off_at")
      VALUES (pair."agent_id", pair."workspace_id", pair."server_id", pair."state_by_user_id", pair."state_at")
      ON CONFLICT DO NOTHING;
  END IF;
  IF TG_OP = 'DELETE' OR (pair."blocked_tools" = '{}' AND pair."only_tools" IS NULL) THEN
    DELETE FROM "agent_workspace_mcp_server_tools"
      WHERE "agent_id" = pair."agent_id" AND "server_id" = pair."server_id";
  ELSE
    INSERT INTO "agent_workspace_mcp_server_tools" ("agent_id", "workspace_id", "server_id", "blocked", "changed_by_user_id", "changed_at")
      VALUES (pair."agent_id", pair."workspace_id", pair."server_id", pair."blocked_tools", pair."blocked_by_user_id", COALESCE(pair."blocked_at", now()))
      ON CONFLICT ("agent_id", "server_id") DO UPDATE SET
        "blocked" = excluded."blocked", "changed_by_user_id" = excluded."changed_by_user_id", "changed_at" = excluded."changed_at";
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
-- A tool of "ask_tools" is one of "blocked_tools" too, so one a write takes out
-- of the blocked is asked about no more. Every other stays as it is.
CREATE FUNCTION "agent_mcp_asks_follow_blocks"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."ask_tools" := ARRAY(
    SELECT t FROM unnest(NEW."ask_tools") AS t
    WHERE t = ANY (NEW."blocked_tools") OR NOT t = ANY (OLD."blocked_tools")
    ORDER BY t);
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "agent_mcp_asks_follow_blocks" BEFORE UPDATE OF "blocked_tools" ON "agent_mcp_server_settings" FOR EACH ROW WHEN (OLD."blocked_tools" IS DISTINCT FROM NEW."blocked_tools" AND NEW."ask_tools" <> '{}') EXECUTE FUNCTION "agent_mcp_asks_follow_blocks"();
