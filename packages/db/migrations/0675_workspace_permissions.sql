CREATE TABLE "workspace_permission_policies" (
	"workspace_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"policy" jsonb NOT NULL,
	"changed_by" uuid NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_permission_policies_workspace_id_revision_pk" PRIMARY KEY("workspace_id","revision"),
	CONSTRAINT "workspace_permission_policies_revision_check" CHECK ("workspace_permission_policies"."revision" > 0),
	CONSTRAINT "workspace_permission_policies_workspace_check" CHECK (("workspace_permission_policies"."policy" ->> 'workspace_id') IS NOT DISTINCT FROM "workspace_permission_policies"."workspace_id"::text)
);
--> statement-breakpoint
ALTER TABLE "workspace_permission_policies" ADD CONSTRAINT "workspace_permission_policies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_permission_policies" ADD CONSTRAINT "workspace_permission_policies_changed_by_users_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;