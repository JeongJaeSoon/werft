-- migrate:no-transaction
-- A person's connection may now name `bearer` as well as `oauth`, as an
-- agent's does: the CHECK's last clause, which held a person's row to
-- `oauth`, goes. The other two clauses are as 0586 wrote them.
-- It only widens, so every row and every write an older image makes still
-- passes. The CHECK is dropped and added again NOT VALID in one statement, so
-- no write lands between, then validated in a statement of its own, so no
-- scan holds a write lock. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "workspace_mcp_connections" DROP CONSTRAINT IF EXISTS "workspace_mcp_connections_auth_kind_check", ADD CONSTRAINT "workspace_mcp_connections_auth_kind_check" CHECK (("workspace_mcp_connections"."subject" = 'workspace') = ("workspace_mcp_connections"."auth_kind" IS NULL) AND ("workspace_mcp_connections"."auth_kind" IS NULL OR "workspace_mcp_connections"."auth_kind" IN ('oauth', 'bearer'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "workspace_mcp_connections" VALIDATE CONSTRAINT "workspace_mcp_connections_auth_kind_check";--> statement-breakpoint
RESET lock_timeout;
