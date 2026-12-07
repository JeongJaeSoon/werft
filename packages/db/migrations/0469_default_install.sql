-- What an agent created from now on starts with: a workspace MCP server it
-- starts with on (default_install), and a skill it starts with attached
-- (skill_default_installs, a row per name: a skill has no row of its own).
-- The column's default is a constant, so no row is rewritten, and true, as
-- every server was on for a new agent before: a host from before it reads
-- and writes the table as it did. The ALTER waits on no other session's lock
-- for long, behind which every writer of the table would queue.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "skill_default_installs" (
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"set_by" uuid,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_default_installs_pk" PRIMARY KEY("workspace_id","name"),
	CONSTRAINT "skill_default_installs_name_check" CHECK ("skill_default_installs"."name" ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$')
);
--> statement-breakpoint
ALTER TABLE "workspace_mcp_servers" ADD COLUMN "default_install" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "skill_default_installs" ADD CONSTRAINT "skill_default_installs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;