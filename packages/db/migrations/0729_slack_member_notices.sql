-- migrate:no-transaction
-- The direct messages the workspace's own Slack app sends its members: a row
-- per event, kind and person; when each install last became verified, before
-- which nothing is told; and the index that finds the few receipts to tell of.
--
-- The column is nullable with no default, so no row is rewritten. The index on
-- receipts is built concurrently. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "slack_member_notices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"slack_app_id" uuid NOT NULL,
	"installation_id" uuid NOT NULL,
	"source_key" text NOT NULL,
	"kind" text NOT NULL,
	"user_id" uuid NOT NULL,
	"slack_user_id" text,
	"facts" jsonb NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempted_at" timestamp with time zone,
	"slack_ts" text,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "slack_member_notices_event_key" UNIQUE("workspace_id","source_key","kind","user_id"),
	CONSTRAINT "slack_member_notices_status_check" CHECK ("slack_member_notices"."status" IN ('pending', 'sending', 'sent', 'skipped', 'failed', 'uncertain')),
	CONSTRAINT "slack_member_notices_recipient_check" CHECK ("slack_member_notices"."slack_user_id" ~ '^[UW][A-Z0-9]+$' AND ("slack_member_notices"."slack_user_id" IS NOT NULL OR "slack_member_notices"."status" = 'skipped')),
	CONSTRAINT "slack_member_notices_settled_check" CHECK (("slack_member_notices"."status" IN ('pending', 'sending')) = ("slack_member_notices"."settled_at" IS NULL))
);--> statement-breakpoint
ALTER TABLE "slack_installations" ADD COLUMN IF NOT EXISTS "connected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slack_member_notices" DROP CONSTRAINT IF EXISTS "slack_member_notices_workspace_id_workspaces_id_fk", ADD CONSTRAINT "slack_member_notices_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_member_notices" DROP CONSTRAINT IF EXISTS "slack_member_notices_slack_app_id_slack_apps_id_fk", ADD CONSTRAINT "slack_member_notices_slack_app_id_slack_apps_id_fk" FOREIGN KEY ("slack_app_id") REFERENCES "public"."slack_apps"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_member_notices" DROP CONSTRAINT IF EXISTS "slack_member_notices_installation_id_slack_installations_id_fk", ADD CONSTRAINT "slack_member_notices_installation_id_slack_installations_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."slack_installations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_member_notices" DROP CONSTRAINT IF EXISTS "slack_member_notices_user_id_users_id_fk", ADD CONSTRAINT "slack_member_notices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_member_notices_open_idx" ON "slack_member_notices" USING btree ("next_attempt_at") WHERE "slack_member_notices"."status" IN ('pending', 'sending');--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "receipts_member_notice_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "receipts_member_notice_idx" ON "receipts" USING btree ("owner_id","created_at") WHERE "receipts"."operation" IN ('revoke_api_key', 'transfer_primary_owner', 'set_primary_owner', 'disconnect_slack_system_app', 'delete_slack_app');--> statement-breakpoint
RESET lock_timeout;
