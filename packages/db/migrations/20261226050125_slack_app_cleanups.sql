CREATE TABLE "slack_app_cleanups" (
	"slack_app_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"receipt_id" uuid,
	"attempts" integer NOT NULL,
	"next_at" timestamp with time zone,
	"delete_refused" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "slack_app_cleanups" ADD CONSTRAINT "slack_app_cleanups_slack_app_id_slack_apps_id_fk" FOREIGN KEY ("slack_app_id") REFERENCES "public"."slack_apps"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_app_cleanups" ADD CONSTRAINT "slack_app_cleanups_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;