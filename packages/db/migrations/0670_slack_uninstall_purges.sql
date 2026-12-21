-- The book of deletes owed for removed Slack installs. Its foreign keys wait
-- on writers of the tables they name, so the wait ends and it is run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "slack_uninstall_purges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"installation_id" uuid NOT NULL,
	"revoked_at" timestamp with time zone NOT NULL,
	"booked_by_user_id" uuid,
	"purge_after" timestamp with time zone NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"cancelled_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"session_ids" uuid[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "slack_uninstall_purges_removal_key" UNIQUE("installation_id","revoked_at")
);
--> statement-breakpoint
ALTER TABLE "slack_uninstall_purges" ADD CONSTRAINT "slack_uninstall_purges_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_uninstall_purges" ADD CONSTRAINT "slack_uninstall_purges_installation_id_slack_installations_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."slack_installations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "slack_uninstall_purges_open_idx" ON "slack_uninstall_purges" USING btree ("purge_after") WHERE "slack_uninstall_purges"."cancelled_at" IS NULL AND "slack_uninstall_purges"."finished_at" IS NULL;