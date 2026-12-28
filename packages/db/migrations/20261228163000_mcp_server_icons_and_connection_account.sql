CREATE TABLE "workspace_mcp_server_icons" (
	"server_id" uuid PRIMARY KEY NOT NULL,
	"content_type" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"version" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_mcp_server_icons_content_type_check" CHECK ("workspace_mcp_server_icons"."content_type" IN ('image/jpeg', 'image/png', 'image/webp'))
);
--> statement-breakpoint
ALTER TABLE "workspace_mcp_connections" ADD COLUMN "account" jsonb;--> statement-breakpoint
ALTER TABLE "workspace_mcp_server_icons" ADD CONSTRAINT "workspace_mcp_server_icons_server_id_workspace_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."workspace_mcp_servers"("id") ON DELETE cascade ON UPDATE no action;