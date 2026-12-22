-- migrate:no-transaction
-- The book of deletes owed for removed Slack installs. Its rows say what was
-- deleted and when, so none is ever deleted: a trigger refuses it, and the app
-- role has no DELETE on the table (app-role.ts). The outbox index finds an
-- install's rows without a scan of the whole outbox; it is built CONCURRENTLY
-- so no write to slack_outbox waits on it, dropped first, as a build that
-- failed leaves an invalid index a second run would keep. The foreign keys
-- wait on writers of the tables they name, so the wait ends, and the migration
-- is run again: every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "slack_uninstall_purges" (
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
	CONSTRAINT "slack_uninstall_purges_removal_key" UNIQUE("installation_id","revoked_at"),
	CONSTRAINT "slack_uninstall_purges_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "slack_uninstall_purges_installation_id_slack_installations_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."slack_installations"("id") ON DELETE no action ON UPDATE no action
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_uninstall_purges_open_idx" ON "slack_uninstall_purges" USING btree ("purge_after") WHERE "slack_uninstall_purges"."cancelled_at" IS NULL AND "slack_uninstall_purges"."finished_at" IS NULL;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "slack_uninstall_purges_refuse_delete"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'slack_uninstall_purges keeps its rows';
END
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "slack_uninstall_purges_keep_rows" ON "slack_uninstall_purges";--> statement-breakpoint
CREATE TRIGGER "slack_uninstall_purges_keep_rows" BEFORE DELETE ON "slack_uninstall_purges"
  FOR EACH ROW EXECUTE FUNCTION "slack_uninstall_purges_refuse_delete"();--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_installation_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_installation_idx" ON "slack_outbox" USING btree ("installation_id");--> statement-breakpoint
RESET lock_timeout;
