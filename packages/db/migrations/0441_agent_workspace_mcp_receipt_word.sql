-- A save by a control-host from before default-on (one still running in the
-- gap before the apps move to this image, or again after a rollback) writes
-- the agent's rows in agent_workspace_mcp_servers and a
-- set_agent_workspace_mcp receipt, and knows nothing of
-- agent_workspace_mcp_servers_off: a server it turns off would read here as on
-- by default, and one it turns on again would stay off. Each such receipt now
-- carries its word into the off pairs in the transaction that writes it: a
-- server in its before and not in its after is turned off, one in its after
-- and not in its before is turned on. A save by this release did the same
-- before writing its receipt, so for it nothing changes. A server in both is
-- no word: an earlier control-host read an off pair it found in
-- agent_workspace_mcp_servers as on and saved it unchanged.
CREATE OR REPLACE FUNCTION "agent_workspace_mcp_receipt_word"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  agent_ref uuid;
  before_ids text[];
  after_ids text[];
BEGIN
  IF jsonb_typeof(NEW."result" -> 'before') IS DISTINCT FROM 'array'
    OR jsonb_typeof(NEW."result" -> 'after') IS DISTINCT FROM 'array'
    OR coalesce(NEW."result" ->> 'agent_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  agent_ref := (NEW."result" ->> 'agent_id')::uuid;
  SELECT coalesce(array_agg(e ->> 'id'), '{}') INTO before_ids
  FROM jsonb_array_elements(NEW."result" -> 'before') AS e;
  SELECT coalesce(array_agg(e ->> 'id'), '{}') INTO after_ids
  FROM jsonb_array_elements(NEW."result" -> 'after') AS e;
  INSERT INTO "agent_workspace_mcp_servers_off" ("agent_id", "workspace_id", "server_id")
  SELECT a."id", a."workspace_id", s."id"
  FROM "agents" a
  JOIN "workspace_mcp_servers" s ON s."workspace_id" = a."workspace_id"
  WHERE a."id" = agent_ref
    AND s."deleted_at" IS NULL
    AND s."id"::text = ANY (before_ids)
    AND NOT s."id"::text = ANY (after_ids)
  ON CONFLICT DO NOTHING;
  DELETE FROM "agent_workspace_mcp_servers_off"
  WHERE "agent_id" = agent_ref
    AND "server_id"::text = ANY (after_ids)
    AND NOT "server_id"::text = ANY (before_ids);
  RETURN NULL;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "receipts_agent_workspace_mcp_word" ON "receipts";--> statement-breakpoint
-- Before the catch-up below: creating it waits for every receipt being written
-- now, and a receipt written after it waits for this migration to commit.
CREATE TRIGGER "receipts_agent_workspace_mcp_word" AFTER INSERT ON "receipts" FOR EACH ROW WHEN (NEW."operation" = 'set_agent_workspace_mcp' AND NEW."status" = 'succeeded') EXECUTE FUNCTION "agent_workspace_mcp_receipt_word"();--> statement-breakpoint
-- The receipts written before the trigger, since the off pairs moved apart:
-- each pair takes the last word a receipt gave it, unless its off pair is
-- newer than that word (the default-on migration wrote its off pairs after
-- every receipt it read). Running it again finds every word applied.
WITH "word" AS (
  SELECT DISTINCT ON (a."id", s."id")
    a."id" AS "agent_id", a."workspace_id", s."id" AS "server_id", r."created_at", m."on"
  FROM "receipts" r
  JOIN "agents" a ON a."id"::text = r."result" ->> 'agent_id'
  CROSS JOIN LATERAL (
    (SELECT b ->> 'id', false FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r."result" -> 'before') = 'array' THEN r."result" -> 'before' ELSE '[]' END) AS b
     EXCEPT
     SELECT f ->> 'id', false FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r."result" -> 'after') = 'array' THEN r."result" -> 'after' ELSE '[]' END) AS f)
    UNION ALL
    (SELECT f ->> 'id', true FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r."result" -> 'after') = 'array' THEN r."result" -> 'after' ELSE '[]' END) AS f
     EXCEPT
     SELECT b ->> 'id', true FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r."result" -> 'before') = 'array' THEN r."result" -> 'before' ELSE '[]' END) AS b)
  ) AS m("server_id", "on")
  JOIN "workspace_mcp_servers" s
    ON s."id"::text = m."server_id" AND s."workspace_id" = a."workspace_id"
  WHERE r."operation" = 'set_agent_workspace_mcp'
    AND r."status" = 'succeeded'
    AND jsonb_typeof(r."result" -> 'before') = 'array'
    AND jsonb_typeof(r."result" -> 'after') = 'array'
    AND s."deleted_at" IS NULL
  ORDER BY a."id", s."id", r."created_at" DESC, r."id" DESC
), "turned_on" AS (
  DELETE FROM "agent_workspace_mcp_servers_off" o
  USING "word" w
  WHERE w."on"
    AND o."agent_id" = w."agent_id"
    AND o."server_id" = w."server_id"
    AND o."turned_off_at" < w."created_at"
)
INSERT INTO "agent_workspace_mcp_servers_off" ("agent_id", "workspace_id", "server_id", "turned_off_at")
SELECT "agent_id", "workspace_id", "server_id", "created_at" FROM "word" WHERE NOT "on"
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- A pair left in both tables reads as off here and as on to an earlier
-- control-host. The off pair wins, so a rollback reads it as off too.
DELETE FROM "agent_workspace_mcp_servers" n
USING "agent_workspace_mcp_servers_off" o
WHERE n."agent_id" = o."agent_id" AND n."server_id" = o."server_id";
