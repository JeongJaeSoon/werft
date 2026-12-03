-- An agent's off pairs move out of agent_workspace_mcp_servers, whose rows a
-- control-host from before default-on reads as servers the agent has on: an
-- off row there turned the server on for it, and its save deleted the row,
-- leaving the server on after the upgrade too. The rows left there are the
-- ones left on, so that reader sees every off pair as off. Every statement
-- may run again: a moved pair is no longer there to move.
CREATE TABLE IF NOT EXISTS "agent_workspace_mcp_servers_off" (
	"agent_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"server_id" uuid NOT NULL,
	"turned_off_by_user_id" uuid,
	"turned_off_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_workspace_mcp_servers_off_agent_id_server_id_pk" PRIMARY KEY("agent_id","server_id")
);
--> statement-breakpoint
INSERT INTO "agent_workspace_mcp_servers_off" ("agent_id", "workspace_id", "server_id", "turned_off_by_user_id", "turned_off_at")
SELECT "agent_id", "workspace_id", "server_id", "added_by_user_id", "added_at"
FROM "agent_workspace_mcp_servers"
WHERE "enabled" = false
ON CONFLICT DO NOTHING;--> statement-breakpoint
DELETE FROM "agent_workspace_mcp_servers" WHERE "enabled" = false;--> statement-breakpoint
ALTER TABLE "agent_workspace_mcp_servers_off" DROP CONSTRAINT IF EXISTS "agent_workspace_mcp_servers_off_agent_fk", ADD CONSTRAINT "agent_workspace_mcp_servers_off_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_workspace_mcp_servers_off" DROP CONSTRAINT IF EXISTS "agent_workspace_mcp_servers_off_server_fk", ADD CONSTRAINT "agent_workspace_mcp_servers_off_server_fk" FOREIGN KEY ("workspace_id","server_id") REFERENCES "public"."workspace_mcp_servers"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_workspace_mcp_servers_off_server_idx" ON "agent_workspace_mcp_servers_off" USING btree ("server_id");
