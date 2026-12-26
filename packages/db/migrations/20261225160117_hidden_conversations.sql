CREATE TABLE "conversation_hide_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"session_id" uuid,
	"topic_id" uuid,
	"state" text NOT NULL,
	"reason" text,
	"requested_by_user_id" uuid NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	"settled_by_user_id" uuid,
	CONSTRAINT "conversation_hide_requests_value_check" CHECK ("conversation_hide_requests"."state" IN ('waiting','hidden','refused','cancelled')
        AND ("conversation_hide_requests"."reason" IS NULL
          OR "conversation_hide_requests"."reason" IN ('sensitive','mistake','other'))
        AND num_nonnulls("conversation_hide_requests"."session_id", "conversation_hide_requests"."topic_id") > 0
        AND ("conversation_hide_requests"."state" = 'waiting') = ("conversation_hide_requests"."settled_at" IS NULL)
        AND ("conversation_hide_requests"."settled_at" IS NOT NULL OR "conversation_hide_requests"."settled_by_user_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "hidden_conversations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"session_id" uuid,
	"topic_id" uuid,
	"slack_team_id" text,
	"slack_channel_id" text,
	"slack_thread_ts" text,
	"state" text NOT NULL,
	"reason" text NOT NULL,
	"hidden_by_user_id" uuid,
	"hider_saw" boolean NOT NULL,
	"hidden_at" timestamp with time zone NOT NULL,
	"delete_reason" text,
	"delete_by_user_id" uuid,
	"delete_after" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"deletion_released_at" timestamp with time zone,
	CONSTRAINT "hidden_conversations_value_check" CHECK ("hidden_conversations"."state" IN ('hidden','delete_scheduled','deleting','deleted')
        AND "hidden_conversations"."reason" IN ('sensitive','mistake','other','asked')
        AND ("hidden_conversations"."delete_reason" IS NULL
          OR "hidden_conversations"."delete_reason" IN ('personal_data','secret','requested','other'))),
	CONSTRAINT "hidden_conversations_names_check" CHECK (num_nonnulls("hidden_conversations"."session_id", "hidden_conversations"."topic_id") > 0
        AND num_nonnulls("hidden_conversations"."slack_team_id", "hidden_conversations"."slack_channel_id", "hidden_conversations"."slack_thread_ts") IN (0, 3)),
	CONSTRAINT "hidden_conversations_state_check" CHECK (num_nonnulls("hidden_conversations"."delete_reason", "hidden_conversations"."delete_after")
          = CASE WHEN "hidden_conversations"."state" = 'hidden' THEN 0 ELSE 2 END
        AND ("hidden_conversations"."state" <> 'hidden' OR "hidden_conversations"."delete_by_user_id" IS NULL)
        AND ("hidden_conversations"."state" = 'deleted') = ("hidden_conversations"."deleted_at" IS NOT NULL)
        AND ("hidden_conversations"."state" = 'hidden' OR "hidden_conversations"."deletion_released_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "hidden_sessions" (
	"session_id" uuid NOT NULL,
	"hidden_id" uuid NOT NULL,
	"relation" text NOT NULL,
	CONSTRAINT "hidden_sessions_pkey" PRIMARY KEY("session_id","hidden_id"),
	CONSTRAINT "hidden_sessions_relation_check" CHECK ("hidden_sessions"."relation" IN ('own','copy'))
);
--> statement-breakpoint
ALTER TABLE "channel_summary_line_sources" ADD COLUMN "thread_ts" text;--> statement-breakpoint
ALTER TABLE "hidden_sessions" ADD CONSTRAINT "hidden_sessions_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_hide_requests_topic_uniq" ON "conversation_hide_requests" USING btree ("topic_id") WHERE "conversation_hide_requests"."topic_id" IS NOT NULL AND "conversation_hide_requests"."state" = 'waiting';--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_hide_requests_session_uniq" ON "conversation_hide_requests" USING btree ("session_id") WHERE "conversation_hide_requests"."session_id" IS NOT NULL AND "conversation_hide_requests"."state" = 'waiting';--> statement-breakpoint
CREATE INDEX "conversation_hide_requests_waiting_idx" ON "conversation_hide_requests" USING btree ("workspace_id","requested_at","id") WHERE "conversation_hide_requests"."state" = 'waiting';--> statement-breakpoint
CREATE UNIQUE INDEX "hidden_conversations_thread_uniq" ON "hidden_conversations" USING btree ("workspace_id","slack_team_id","slack_channel_id","slack_thread_ts",(CASE WHEN "state" IN ('deleting', 'deleted') THEN "id"::text ELSE '' END)) WHERE "hidden_conversations"."slack_thread_ts" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "hidden_conversations_topic_uniq" ON "hidden_conversations" USING btree ("topic_id",(CASE WHEN "state" IN ('deleting', 'deleted') THEN "id"::text ELSE '' END)) WHERE "hidden_conversations"."topic_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "hidden_conversations_session_uniq" ON "hidden_conversations" USING btree ("session_id") WHERE "hidden_conversations"."topic_id" IS NULL AND "hidden_conversations"."slack_thread_ts" IS NULL;--> statement-breakpoint
CREATE INDEX "hidden_conversations_workspace_idx" ON "hidden_conversations" USING btree ("workspace_id","hidden_at","id");--> statement-breakpoint
CREATE INDEX "hidden_conversations_delete_after_idx" ON "hidden_conversations" USING btree ("delete_after") WHERE "hidden_conversations"."state" IN ('delete_scheduled', 'deleting');--> statement-breakpoint
CREATE INDEX "hidden_sessions_hidden_idx" ON "hidden_sessions" USING btree ("hidden_id");