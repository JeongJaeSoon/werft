-- migrate:no-transaction
-- Work that stopped for want of an account of an MCP server, to go on with
-- once one is connected. An image before this one neither reads nor writes the
-- table.
--
-- `mcp_account_asks` grows with use, so its new index is built concurrently.
-- Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_connection_waits" (
	"id" uuid PRIMARY KEY NOT NULL,
	"server_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"turn_sequence" integer NOT NULL,
	"requester_user_id" uuid NOT NULL,
	"account" text,
	"state" text DEFAULT 'waiting' NOT NULL,
	"needs_person" text,
	"judged_at" timestamp with time zone NOT NULL,
	"since" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mcp_connection_waits_account_check" CHECK ("mcp_connection_waits"."account" IS NULL OR "mcp_connection_waits"."account" IN ('own', 'agent', 'workspace')),
	CONSTRAINT "mcp_connection_waits_needs_person_check" CHECK ("mcp_connection_waits"."needs_person" IS NULL OR "mcp_connection_waits"."needs_person" IN ('stopped', 'outside')),
	CONSTRAINT "mcp_connection_waits_state_check" CHECK ("mcp_connection_waits"."state" IN ('waiting', 'going_on', 'went_on', 'ended'))
);
--> statement-breakpoint
ALTER TABLE "mcp_connection_waits" DROP CONSTRAINT IF EXISTS "mcp_connection_waits_server_id_workspace_mcp_servers_id_fk", ADD CONSTRAINT "mcp_connection_waits_server_id_workspace_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."workspace_mcp_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_connection_waits" DROP CONSTRAINT IF EXISTS "mcp_connection_waits_session_id_sessions_id_fk", ADD CONSTRAINT "mcp_connection_waits_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_connection_waits_turn_server_idx" ON "mcp_connection_waits" USING btree ("session_id","turn_sequence","server_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_connection_waits_server_idx" ON "mcp_connection_waits" USING btree ("server_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_connection_waits_todo_idx" ON "mcp_connection_waits" USING btree ("since") WHERE "mcp_connection_waits"."state" IN ('waiting', 'going_on');--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "mcp_account_asks_open_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "mcp_account_asks_open_idx" ON "mcp_account_asks" USING btree ("requester_user_id") WHERE "mcp_account_asks"."state" = 'open';--> statement-breakpoint
RESET lock_timeout;
