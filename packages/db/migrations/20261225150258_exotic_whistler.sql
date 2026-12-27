-- migrate:no-transaction
-- The note an agent keeps of its work, what a stop waits on and who asked it,
-- the files attached to a Slack post and which of them could not be read, what
-- a person asks by an emoji on one, the emoji that tells where a request
-- stands, and who is to be told of its end. The new columns are nullable or
-- have a constant default, so no row is rewritten. Each CHECK is added NOT
-- VALID, dropped first in the same statement so no write lands between, then
-- validated in a statement of its own. The ALTERs would queue writers behind
-- them while they wait on another session's lock, so that wait ends. An older
-- image leaves a finish_dm row pending. The last two indexes are on tables that
-- grow, so they are built without blocking writes. Every statement may run
-- again after a failure part way.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session_progress_notes" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"turn_sequence" integer NOT NULL,
	"plan" text,
	"now" text,
	"changed" text,
	"learned" text,
	"blocked_on" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_progress_notes_said_check" CHECK ("session_progress_notes"."plan" IS NOT NULL OR "session_progress_notes"."now" IS NOT NULL),
	CONSTRAINT "session_progress_notes_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session_unread_files" (
	"session_id" uuid NOT NULL,
	"file_id" text NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "session_unread_files_pk" PRIMARY KEY("session_id","file_id"),
	CONSTRAINT "session_unread_files_reason_check" CHECK ("session_unread_files"."reason" IN ('no_permission','too_large','unsupported','external','deleted','failed')),
	CONSTRAINT "session_unread_files_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "slack_emoji_asks" (
	"workspace_id" uuid NOT NULL,
	"team_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"post_ts" text NOT NULL,
	"ask" text NOT NULL,
	"ts" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_emoji_asks_pk" PRIMARY KEY("workspace_id","team_id","channel_id","post_ts","ask"),
	CONSTRAINT "slack_emoji_asks_ask_check" CHECK ("slack_emoji_asks"."ask" IN ('take','look','tidy')),
	CONSTRAINT "slack_emoji_asks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "slack_emoji_asks_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "slack_finish_tells" (
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"team_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"ts" text NOT NULL,
	"slack_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_finish_tells_pk" PRIMARY KEY("agent_id","team_id","channel_id","ts","slack_user_id"),
	CONSTRAINT "slack_finish_tells_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "slack_finish_tells_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "slack_request_marks" (
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"installation_id" uuid NOT NULL,
	"team_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"ts" text NOT NULL,
	"ask_ts" text NOT NULL,
	"shown" text,
	"placed" text[] DEFAULT '{}'::text[] NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_request_marks_pk" PRIMARY KEY("agent_id","team_id","channel_id","ts"),
	CONSTRAINT "slack_request_marks_shown_check" CHECK ("slack_request_marks"."shown" IS NULL OR "slack_request_marks"."shown" IN ('eyes','raising_hand','white_check_mark','warning')),
	CONSTRAINT "slack_request_marks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "slack_request_marks_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "slack_request_marks_installation_id_slack_installations_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."slack_installations"("id") ON DELETE no action ON UPDATE no action
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_emoji_asks_ts_idx" ON "slack_emoji_asks" USING btree ("agent_id","team_id","channel_id","ts");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_request_marks_due_idx" ON "slack_request_marks" USING btree ("next_at") WHERE "slack_request_marks"."settled_at" IS NULL;--> statement-breakpoint
ALTER TABLE "session_stops" ADD COLUMN IF NOT EXISTS "waits" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "session_stops" ADD COLUMN IF NOT EXISTS "asked_by" uuid;--> statement-breakpoint
ALTER TABLE "slack_post_authors" ADD COLUMN IF NOT EXISTS "files" jsonb;--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'routine_proposal', 'channel_introduction', 'publish_notice', 'channel_scope_notice', 'agent_admin_dm', 'listen_change', 'publish_dm', 'look_around_post', 'look_around_proposal', 'budget_notice', 'finish_dm')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_channel_check", ADD CONSTRAINT "slack_outbox_channel_check" CHECK ("slack_outbox"."channel_id" !~ '^[UW]' OR "slack_outbox"."kind" IN ('model_notice', 'approval_dm', 'agent_admin_dm', 'publish_dm', 'finish_dm')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_channel_check";--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_foot_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_foot_idx" ON "slack_outbox" USING btree ("settle_next_at") WHERE "slack_outbox"."kind" = 'reply' AND "slack_outbox"."status" = 'sent' AND ("slack_outbox"."settle_state" = 'due' OR "slack_outbox"."settle_uncertain_latest_at" IS NOT NULL OR "slack_outbox"."settle_rendered" LIKE 'foot:wait:%');--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "slack_post_authors_files_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_post_authors_files_idx" ON "slack_post_authors" USING gin ("files" jsonb_path_ops) WHERE "slack_post_authors"."files" IS NOT NULL;
