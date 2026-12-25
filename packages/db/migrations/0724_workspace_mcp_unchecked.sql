-- migrate:no-transaction
-- A workspace MCP server may be `unchecked`: imported, and not yet connected
-- in this installation. Both CHECKs only widen: each dropped and added again
-- NOT VALID in one statement, so no write lands between, then validated in a
-- statement of its own, so no scan holds a write lock. Every statement may
-- run again.
-- A release before this one reads such a row as one judged public. The
-- trigger keeps it from connecting one, so it sends no token and reads no
-- tools for it: its write fails.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" DROP CONSTRAINT IF EXISTS "workspace_mcp_servers_network_check", ADD CONSTRAINT "workspace_mcp_servers_network_check" CHECK ("workspace_mcp_servers"."network" IN ('public', 'private', 'unchecked')) NOT VALID;--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" VALIDATE CONSTRAINT "workspace_mcp_servers_network_check";--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" DROP CONSTRAINT IF EXISTS "workspace_mcp_servers_oauth_check", ADD CONSTRAINT "workspace_mcp_servers_oauth_check" CHECK ("workspace_mcp_servers"."deleted_at" IS NOT NULL OR "workspace_mcp_servers"."oauth" IS NOT NULL OR "workspace_mcp_servers"."network" IS NOT DISTINCT FROM 'unchecked' OR ("workspace_mcp_servers"."auth_kind" <> 'oauth' AND ("workspace_mcp_servers"."accepted_auth_kinds" IS NULL OR NOT ('oauth' = ANY ("workspace_mcp_servers"."accepted_auth_kinds"))))) NOT VALID;--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" VALIDATE CONSTRAINT "workspace_mcp_servers_oauth_check";--> statement-breakpoint
CREATE OR REPLACE FUNCTION "workspace_mcp_connections_checked_server"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."state" <> 'none' AND EXISTS (
    SELECT 1 FROM "workspace_mcp_servers" WHERE "id" = NEW."server_id" AND "network" = 'unchecked'
  ) THEN
    RAISE EXCEPTION 'workspace_mcp_connections: an unchecked server takes no connection';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "workspace_mcp_connections_checked_server" ON "workspace_mcp_connections";--> statement-breakpoint
CREATE TRIGGER "workspace_mcp_connections_checked_server" BEFORE INSERT OR UPDATE OF "state" ON "workspace_mcp_connections"
  FOR EACH ROW EXECUTE FUNCTION "workspace_mcp_connections_checked_server"();--> statement-breakpoint
RESET lock_timeout;
