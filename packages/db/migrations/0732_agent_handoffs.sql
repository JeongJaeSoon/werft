-- migrate:no-transaction
-- Work an agent hands another: the work itself, what the two wrote each other,
-- the conversation turns its answers wake, and the one line its Slack thread
-- has for it. All new and empty; a session made for such work says which agent
-- and which session handed it on, null in the rows before.
-- The outbox takes the kind of that line, which is kept in place by a progress
-- key as the progress kind is. Its CHECKs only widen: each is dropped and
-- added again NOT VALID in one statement, so no write lands between, then
-- validated in a statement of its own, so no scan holds a write lock. Every
-- statement may run again. An image before this one never reads the new tables
-- and columns and leaves a row of the new kind pending.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_handoffs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"giver_agent_id" uuid NOT NULL,
	"receiver_agent_id" uuid NOT NULL,
	"giver_session_id" uuid,
	"giver_turn_sequence" integer,
	"giver_topic_id" uuid,
	"giver_turn_id" uuid,
	"giver_source_ts" text,
	"conversation_id" uuid,
	"share_scope" text,
	"told_channels" jsonb,
	"send_key" text NOT NULL,
	"title" text,
	"state" text DEFAULT 'opening' NOT NULL,
	"asked_by_user_id" uuid NOT NULL,
	"asked_auth" jsonb,
	"person_wrote_at" timestamp with time zone NOT NULL,
	"receiver_session_id" uuid,
	"open_tries" integer DEFAULT 0 NOT NULL,
	"next_open_at" timestamp with time zone,
	"look_again_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"opened_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"end_told_at" timestamp with time zone,
	CONSTRAINT "agent_handoffs_receiver_session_uniq" UNIQUE("receiver_session_id"),
	CONSTRAINT "agent_handoffs_state_check" CHECK ("agent_handoffs"."state" IN ('opening', 'working', 'asking', 'held', 'ended')),
	CONSTRAINT "agent_handoffs_agents_check" CHECK ("agent_handoffs"."giver_agent_id" <> "agent_handoffs"."receiver_agent_id"),
	CONSTRAINT "agent_handoffs_place_check" CHECK (("agent_handoffs"."giver_session_id" IS NULL) = ("agent_handoffs"."giver_turn_sequence" IS NULL)
        AND ("agent_handoffs"."giver_topic_id" IS NULL) = ("agent_handoffs"."giver_turn_id" IS NULL)
        AND ("agent_handoffs"."giver_topic_id" IS NULL) = ("agent_handoffs"."giver_source_ts" IS NULL)
        AND num_nonnulls("agent_handoffs"."giver_session_id", "agent_handoffs"."giver_topic_id") = 1
        AND ("agent_handoffs"."giver_topic_id" IS NULL OR "agent_handoffs"."conversation_id" IS NOT NULL)),
	CONSTRAINT "agent_handoffs_share_scope_check" CHECK ("agent_handoffs"."share_scope" IS NULL OR ("agent_handoffs"."share_scope" IN ('private', 'private_channel') AND "agent_handoffs"."giver_topic_id" IS NOT NULL)),
	CONSTRAINT "agent_handoffs_send_key_check" CHECK (char_length("agent_handoffs"."send_key") BETWEEN 1 AND 256),
	CONSTRAINT "agent_handoffs_title_check" CHECK ("agent_handoffs"."title" IS NULL OR char_length("agent_handoffs"."title") BETWEEN 1 AND 80),
	CONSTRAINT "agent_handoffs_open_tries_check" CHECK ("agent_handoffs"."open_tries" >= 0),
	CONSTRAINT "agent_handoffs_opened_check" CHECK (("agent_handoffs"."receiver_session_id" IS NULL) = ("agent_handoffs"."opened_at" IS NULL)
        AND CASE "agent_handoffs"."state"
          WHEN 'opening' THEN "agent_handoffs"."receiver_session_id" IS NULL AND "agent_handoffs"."next_open_at" IS NOT NULL
          WHEN 'ended' THEN "agent_handoffs"."next_open_at" IS NULL
          ELSE "agent_handoffs"."receiver_session_id" IS NOT NULL AND "agent_handoffs"."next_open_at" IS NULL
        END),
	CONSTRAINT "agent_handoffs_ended_check" CHECK (CASE "agent_handoffs"."state"
        WHEN 'ended' THEN "agent_handoffs"."ended_at" IS NOT NULL AND "agent_handoffs"."end_reason" IS NOT NULL
          AND "agent_handoffs"."end_reason" IN ('done', 'declined', 'agent_unavailable', 'agent_paused', 'no_budget', 'asker_gone', 'could_not_start', 'not_answered', 'failed', 'stopped', 'giver_stopped', 'source_deleted')
        ELSE num_nonnulls("agent_handoffs"."ended_at", "agent_handoffs"."end_reason", "agent_handoffs"."end_told_at") = 0
      END),
	CONSTRAINT "agent_handoffs_giver_session_id_sessions_id_fk" FOREIGN KEY ("giver_session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "agent_handoffs_asked_by_user_id_users_id_fk" FOREIGN KEY ("asked_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "agent_handoffs_receiver_session_id_sessions_id_fk" FOREIGN KEY ("receiver_session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "agent_handoffs_giver_fk" FOREIGN KEY ("workspace_id","giver_agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "agent_handoffs_receiver_fk" FOREIGN KEY ("workspace_id","receiver_agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE no action ON UPDATE no action
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "handoff_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"handoff_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"kind" text NOT NULL,
	"written_key" text NOT NULL,
	"body" text,
	"sources" jsonb,
	"text_authors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	"asker_awaited_at" timestamp with time zone,
	CONSTRAINT "handoff_messages_sequence_uniq" UNIQUE("handoff_id","sequence"),
	CONSTRAINT "handoff_messages_written_uniq" UNIQUE("handoff_id","written_key"),
	CONSTRAINT "handoff_messages_sequence_check" CHECK ("handoff_messages"."sequence" >= 1),
	CONSTRAINT "handoff_messages_kind_check" CHECK ("handoff_messages"."kind" IN ('request', 'question', 'answer', 'decline', 'result')),
	CONSTRAINT "handoff_messages_written_key_check" CHECK (char_length("handoff_messages"."written_key") BETWEEN 1 AND 256),
	CONSTRAINT "handoff_messages_body_check" CHECK ("handoff_messages"."body" IS NULL OR char_length("handoff_messages"."body") BETWEEN 1 AND 20000),
	CONSTRAINT "handoff_messages_handoff_id_agent_handoffs_id_fk" FOREIGN KEY ("handoff_id") REFERENCES "public"."agent_handoffs"("id") ON DELETE cascade ON UPDATE no action
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "handoff_wakes" (
	"turn_id" uuid PRIMARY KEY NOT NULL,
	"handoff_id" uuid NOT NULL,
	"input_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"told" jsonb NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "handoff_wakes_input_uniq" UNIQUE("input_id","attempt"),
	CONSTRAINT "handoff_wakes_state_check" CHECK ("handoff_wakes"."state" IN ('open', 'taken', 'again', 'given_up')),
	CONSTRAINT "handoff_wakes_tries_check" CHECK ("handoff_wakes"."attempt" >= 1 AND "handoff_wakes"."failures" BETWEEN 0 AND "handoff_wakes"."attempt"),
	CONSTRAINT "handoff_wakes_handoff_id_agent_handoffs_id_fk" FOREIGN KEY ("handoff_id") REFERENCES "public"."agent_handoffs"("id") ON DELETE cascade ON UPDATE no action
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "handoff_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"giver_session_id" uuid,
	"giver_turn_sequence" integer,
	"giver_turn_id" uuid,
	"installation_id" uuid,
	"channel_id" text,
	"version" integer DEFAULT 0 NOT NULL,
	"look" text,
	"live" boolean DEFAULT true NOT NULL,
	"shown" uuid[] DEFAULT '{}' NOT NULL,
	"look_at" timestamp with time zone DEFAULT now() NOT NULL,
	"judged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "handoff_lines_session_uniq" UNIQUE("giver_session_id","giver_turn_sequence"),
	CONSTRAINT "handoff_lines_turn_uniq" UNIQUE("giver_turn_id"),
	CONSTRAINT "handoff_lines_giver_check" CHECK (("handoff_lines"."giver_session_id" IS NULL) = ("handoff_lines"."giver_turn_sequence" IS NULL)
        AND num_nonnulls("handoff_lines"."giver_session_id", "handoff_lines"."giver_turn_id") = 1),
	CONSTRAINT "handoff_lines_version_check" CHECK ("handoff_lines"."version" >= 0 AND ("handoff_lines"."version" = 0) = ("handoff_lines"."look" IS NULL)
        AND ("handoff_lines"."version" = 0) = ("handoff_lines"."channel_id" IS NULL)
        AND ("handoff_lines"."channel_id" IS NULL) = ("handoff_lines"."installation_id" IS NULL))
);--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "handed_by_agent_id" uuid;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "handed_from_session_id" uuid;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "handed_share_scope" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_handoffs_session_send_uniq" ON "agent_handoffs" USING btree ("giver_session_id","giver_turn_sequence","send_key") WHERE "agent_handoffs"."giver_session_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_handoffs_turn_send_uniq" ON "agent_handoffs" USING btree ("giver_turn_id","send_key") WHERE "agent_handoffs"."giver_turn_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_handoffs_topic_idx" ON "agent_handoffs" USING btree ("giver_topic_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_handoffs_open_idx" ON "agent_handoffs" USING btree ("state","next_open_at") WHERE "agent_handoffs"."state" <> 'ended';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_handoffs_untold_idx" ON "agent_handoffs" USING btree ("ended_at") WHERE "agent_handoffs"."state" = 'ended' AND "agent_handoffs"."end_told_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_handoffs_giver_idx" ON "agent_handoffs" USING btree ("workspace_id","giver_agent_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_handoffs_receiver_idx" ON "agent_handoffs" USING btree ("workspace_id","receiver_agent_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "handoff_messages_sources_idx" ON "handoff_messages" USING gin ("sources" jsonb_path_ops) WHERE "handoff_messages"."sources" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "handoff_wakes_handoff_idx" ON "handoff_wakes" USING btree ("handoff_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "handoff_wakes_open_idx" ON "handoff_wakes" USING btree ("created_at") WHERE "handoff_wakes"."state" = 'open';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "handoff_lines_due_idx" ON "handoff_lines" USING btree ("look_at") WHERE "handoff_lines"."live" OR cardinality("handoff_lines"."shown") > 0;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "handoff_lines_channel_idx" ON "handoff_lines" USING btree ("installation_id","channel_id") WHERE cardinality("handoff_lines"."shown") > 0;--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'routine_proposal', 'channel_introduction', 'publish_notice', 'channel_scope_notice', 'agent_admin_dm', 'listen_change', 'publish_dm', 'look_around_post', 'look_around_proposal', 'budget_notice', 'handoff_line')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_progress_check", ADD CONSTRAINT "slack_outbox_progress_check" CHECK (("slack_outbox"."kind" IN ('progress', 'handoff_line')) = ("slack_outbox"."progress_key" IS NOT NULL) AND ("slack_outbox"."progress_ts" IS NULL OR "slack_outbox"."progress_key" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_progress_check";--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session_endings" (
	"receipt_id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"turn_id" bigint,
	"open_push_ids" uuid[] NOT NULL,
	"work" jsonb,
	"gone_at" timestamp with time zone,
	"told_at" timestamp with time zone,
	"next_look_at" timestamp with time zone DEFAULT now(),
	"read_due_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_endings_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session_ending_notices" (
	"receipt_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"asked_as" text NOT NULL,
	"way" text NOT NULL,
	"told_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone,
	CONSTRAINT "session_ending_notices_receipt_id_user_id_pk" PRIMARY KEY("receipt_id","user_id"),
	CONSTRAINT "session_ending_notices_check" CHECK ("session_ending_notices"."asked_as" IN ('requester', 'agent_admin') AND "session_ending_notices"."way" IN ('slack', 'inbox')),
	CONSTRAINT "session_ending_notices_receipt_id_session_endings_receipt_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."session_endings"("receipt_id") ON DELETE cascade ON UPDATE no action
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_ending_notices_inbox_idx" ON "session_ending_notices" USING btree ("user_id") WHERE "session_ending_notices"."seen_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_endings_session_idx" ON "session_endings" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_endings_look_idx" ON "session_endings" USING btree ("next_look_at") WHERE "session_endings"."next_look_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_endings_read_idx" ON "session_endings" USING btree ("read_due_at") WHERE "session_endings"."read_due_at" IS NOT NULL;--> statement-breakpoint
RESET lock_timeout;
