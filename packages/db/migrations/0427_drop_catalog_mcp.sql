-- v0.6.3 stopped reading the installation catalog MCP; v0.6.2's settings
-- loader and import were its last readers. The agents' catalog selections went
-- unread when 0304 emptied them, which shipped in v0.4.0. The restore tables
-- 0304 filled (retired_catalog_mcp, retired_agent_mcp_settings) stay.
-- contract: mcp_servers last used by v0.6.2
-- contract: agent_mcp_settings last used by v0.3.0
-- The catalog writers' order (lockCatalogWrites): the advisory lock, then the
-- generation row a deleted mcp_servers row would bump.
SELECT pg_advisory_xact_lock(hashtext('catalog-repositories'));--> statement-breakpoint
SELECT 1 FROM "settings_generation" FOR UPDATE;--> statement-breakpoint
-- Counts and server names only: a URL, a reference or a value stays out of the
-- log. 0304 refused every write after it, so all three are zero unless a row
-- was put back past its triggers.
DO $$
DECLARE
  servers integer;
  names text;
  selections integer;
  stored integer;
BEGIN
  SELECT count(*), COALESCE(string_agg("id", ', ' ORDER BY "id"), '') INTO servers, names FROM "mcp_servers";
  SELECT count(*) INTO selections FROM "agent_mcp_settings";
  SELECT count(*) INTO stored FROM "secret_values"
    WHERE "purpose" = 'settings_credential' AND "owner_ref" LIKE 'mcp:%';
  IF servers > 0 OR selections > 0 OR stored > 0 THEN
    RAISE NOTICE 'drop_catalog_mcp: dropped % catalog MCP servers (%), % agent catalog selections, % stored catalog MCP values', servers, names, selections, stored;
  END IF;
END $$;--> statement-breakpoint
-- Every catalog MCP value, a row's or one whose row is already gone: no
-- other setting is named mcp:<id>.
DELETE FROM "secret_values"
  WHERE "purpose" = 'settings_credential' AND "owner_ref" LIKE 'mcp:%';--> statement-breakpoint
DROP TABLE "agent_mcp_settings";--> statement-breakpoint
DROP TABLE "mcp_servers";
