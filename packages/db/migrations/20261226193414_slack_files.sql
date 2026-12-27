-- migrate:no-transaction
-- Files in Slack: those of a post no session may read, those of an earlier
-- post of its thread a session opened, and those an agent picked to go under
-- its answer; and whether an attempt's worker checks what is picked. An image
-- before this one reads none of the tables, never marks an attempt, and leaves
-- a file_post row pending.
--
-- The new column has a constant default, so no row is rewritten and none is
-- backfilled. Each CHECK is added NOT VALID, dropped first in the same
-- statement so no write lands between, then validated in a statement of its
-- own. The ALTERs and the foreign keys would queue writers behind them while
-- they wait on another session's lock, so that wait ends. Every statement may
-- run again after a failure part way.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session_opened_files" (
	"session_id" uuid NOT NULL,
	"file_id" text NOT NULL,
	"turn_sequence" integer NOT NULL,
	"workspace_id" uuid NOT NULL,
	"team_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"ts" text NOT NULL,
	"name" text,
	CONSTRAINT "session_opened_files_pk" PRIMARY KEY("session_id","file_id"),
	CONSTRAINT "session_opened_files_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "session_opened_files_post_fk" FOREIGN KEY ("workspace_id","team_id","channel_id","ts") REFERENCES "public"."slack_post_authors"("workspace_id","team_id","channel_id","ts") ON DELETE cascade ON UPDATE no action
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session_sent_files" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"turn_sequence" integer NOT NULL,
	"attempt_id" text NOT NULL,
	"link_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"path" text NOT NULL,
	"state" text DEFAULT 'picked' NOT NULL,
	"kept" text,
	"sha256" text,
	"bytes" bigint,
	"object_key" text,
	"object_version" text,
	"slack_file_id" text,
	"tries" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone,
	"stopped_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_sent_files_state_check" CHECK ("session_sent_files"."state" IN ('picked','clear','uploaded','posted','kept')),
	CONSTRAINT "session_sent_files_kept_check" CHECK (("session_sent_files"."state" = 'kept') = ("session_sent_files"."kept" IS NOT NULL)
        AND ("session_sent_files"."kept" IS NULL OR "session_sent_files"."kept" IN ('secret','unchecked','too_large','missing','shared','no_answer','withheld','no_permission','refused','unsure','stopped'))),
	CONSTRAINT "session_sent_files_object_check" CHECK ("session_sent_files"."state" IN ('picked', 'kept') OR ("session_sent_files"."object_key" IS NOT NULL AND "session_sent_files"."sha256" IS NOT NULL AND "session_sent_files"."bytes" IS NOT NULL)),
	CONSTRAINT "session_sent_files_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "slack_held_files" (
	"workspace_id" uuid NOT NULL,
	"team_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"ts" text NOT NULL,
	"file_id" text NOT NULL,
	"position" integer NOT NULL,
	"name" text,
	"held" text NOT NULL,
	CONSTRAINT "slack_held_files_pk" PRIMARY KEY("workspace_id","team_id","channel_id","ts","file_id"),
	CONSTRAINT "slack_held_files_held_check" CHECK ("slack_held_files"."held" IN ('too_many','outsider','unknown_poster')),
	CONSTRAINT "slack_held_files_post_fk" FOREIGN KEY ("workspace_id","team_id","channel_id","ts") REFERENCES "public"."slack_post_authors"("workspace_id","team_id","channel_id","ts") ON DELETE cascade ON UPDATE no action
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_opened_files_post_idx" ON "session_opened_files" USING btree ("workspace_id","team_id","channel_id","ts");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_opened_files_file_idx" ON "session_opened_files" USING btree ("workspace_id","team_id","file_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "session_sent_files_path_uniq" ON "session_sent_files" USING btree ("session_id","turn_sequence","path");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_sent_files_due_idx" ON "session_sent_files" USING btree ("next_at") WHERE "session_sent_files"."next_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_held_files_file_idx" ON "slack_held_files" USING btree ("workspace_id","team_id","file_id");--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN IF NOT EXISTS "checks_files" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "session_unread_files" DROP CONSTRAINT IF EXISTS "session_unread_files_reason_check", ADD CONSTRAINT "session_unread_files_reason_check" CHECK ("session_unread_files"."reason" IN ('no_permission','too_large','unsupported','external','deleted','failed','too_many','outsider','unknown_poster')) NOT VALID;--> statement-breakpoint
ALTER TABLE "session_unread_files" VALIDATE CONSTRAINT "session_unread_files_reason_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'routine_proposal', 'channel_introduction', 'publish_notice', 'channel_scope_notice', 'agent_admin_dm', 'listen_change', 'publish_dm', 'look_around_post', 'look_around_proposal', 'budget_notice', 'finish_dm', 'thread_post', 'handoff_line', 'file_post')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
RESET lock_timeout;
