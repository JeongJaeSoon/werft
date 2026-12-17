-- migrate:no-transaction
-- A server may take a static token, an OAuth sign-in or both
-- (`accepted_auth_kinds`), and an agent's or a person's connection names the
-- one it signs in with (`workspace_mcp_connections.auth_kind`). A person's
-- connection signs in with OAuth only. The workspace's own connection keeps signing in with the server's `auth_kind`
-- and never names one, so an older image, which reads only that column and
-- only the workspace's row, reads the same credential as before.
-- Both columns are nullable with no default: no row is rewritten, and a row
-- an older image writes (neither column) passes every CHECK here. A null
-- `accepted_auth_kinds` reads as `auth_kind` alone.
-- The OAuth CHECK only widens: a server that takes OAuth must hold its
-- metadata, as before, and one whose workspace signs in with a token may
-- now hold it too. Each CHECK is dropped and added again NOT VALID in one
-- statement, so no write lands between, then validated in a statement of its
-- own, so no scan holds a write lock. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" ADD COLUMN IF NOT EXISTS "accepted_auth_kinds" text[];--> statement-breakpoint
ALTER TABLE "workspace_mcp_connections" ADD COLUMN IF NOT EXISTS "auth_kind" text;--> statement-breakpoint
ALTER TABLE "workspace_mcp_connections" DROP CONSTRAINT IF EXISTS "workspace_mcp_connections_auth_kind_check", ADD CONSTRAINT "workspace_mcp_connections_auth_kind_check" CHECK (("workspace_mcp_connections"."subject" = 'workspace') = ("workspace_mcp_connections"."auth_kind" IS NULL) AND ("workspace_mcp_connections"."auth_kind" IS NULL OR "workspace_mcp_connections"."auth_kind" IN ('oauth', 'bearer')) AND ("workspace_mcp_connections"."subject" !~ '^user:' OR "workspace_mcp_connections"."auth_kind" = 'oauth')) NOT VALID;--> statement-breakpoint
ALTER TABLE "workspace_mcp_connections" VALIDATE CONSTRAINT "workspace_mcp_connections_auth_kind_check";--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" DROP CONSTRAINT IF EXISTS "workspace_mcp_servers_accepted_auth_kinds_check", ADD CONSTRAINT "workspace_mcp_servers_accepted_auth_kinds_check" CHECK ("workspace_mcp_servers"."accepted_auth_kinds" IS NULL OR (cardinality("workspace_mcp_servers"."accepted_auth_kinds") >= 1 AND "workspace_mcp_servers"."accepted_auth_kinds" <@ ARRAY['oauth', 'bearer'] AND "workspace_mcp_servers"."auth_kind" = ANY ("workspace_mcp_servers"."accepted_auth_kinds"))) NOT VALID;--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" VALIDATE CONSTRAINT "workspace_mcp_servers_accepted_auth_kinds_check";--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" DROP CONSTRAINT IF EXISTS "workspace_mcp_servers_oauth_check", ADD CONSTRAINT "workspace_mcp_servers_oauth_check" CHECK ("workspace_mcp_servers"."deleted_at" IS NOT NULL OR "workspace_mcp_servers"."oauth" IS NOT NULL OR ("workspace_mcp_servers"."auth_kind" <> 'oauth' AND ("workspace_mcp_servers"."accepted_auth_kinds" IS NULL OR NOT ('oauth' = ANY ("workspace_mcp_servers"."accepted_auth_kinds"))))) NOT VALID;--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" VALIDATE CONSTRAINT "workspace_mcp_servers_oauth_check";--> statement-breakpoint
RESET lock_timeout;
