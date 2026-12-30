-- migrate:no-transaction
-- A conversation's continuing talk, the thread each of its messages went to,
-- and the talk summed up. Topics there already stay as they are: threads.
-- Every statement may run again.
ALTER TABLE "conversation_topics" ADD COLUMN IF NOT EXISTS "floor" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_topics" ADD COLUMN IF NOT EXISTS "slack_placed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversation_topics" ADD COLUMN IF NOT EXISTS "session_id" uuid;--> statement-breakpoint
ALTER TABLE "conversation_topics" ADD COLUMN IF NOT EXISTS "summary_held_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversation_topics" DROP CONSTRAINT IF EXISTS "conversation_topics_session_fk";--> statement-breakpoint
ALTER TABLE "conversation_topics" ADD CONSTRAINT "conversation_topics_session_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE set null ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_topics" VALIDATE CONSTRAINT "conversation_topics_session_fk";--> statement-breakpoint
ALTER TABLE "conversation_topics" DROP CONSTRAINT IF EXISTS "conversation_topics_floor_check";--> statement-breakpoint
ALTER TABLE "conversation_topics" ADD CONSTRAINT "conversation_topics_floor_check" CHECK ((NOT "conversation_topics"."floor" OR ("conversation_topics"."slack_thread_ts" IS NULL AND "conversation_topics"."session_id" IS NULL)) AND ("conversation_topics"."slack_placed_at" IS NOT NULL) = ("conversation_topics"."floor" AND "conversation_topics"."slack_channel_id" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_topics" VALIDATE CONSTRAINT "conversation_topics_floor_check";--> statement-breakpoint
ALTER TABLE "conversation_topics" DROP CONSTRAINT IF EXISTS "conversation_topics_slack_check";--> statement-breakpoint
ALTER TABLE "conversation_topics" ADD CONSTRAINT "conversation_topics_slack_check" CHECK (("conversation_topics"."slack_team_id" IS NULL AND "conversation_topics"."slack_channel_id" IS NULL AND "conversation_topics"."slack_thread_ts" IS NULL) OR ("conversation_topics"."slack_team_id" IS NOT NULL AND "conversation_topics"."slack_channel_id" IS NOT NULL AND ("conversation_topics"."floor" OR "conversation_topics"."slack_thread_ts" IS NOT NULL) AND "conversation_topics"."slack_team_id" ~ '^[A-Za-z0-9_-]{1,64}$' AND "conversation_topics"."slack_channel_id" ~ '^[A-Za-z0-9_-]{1,64}$' AND ("conversation_topics"."slack_thread_ts" IS NULL OR "conversation_topics"."slack_thread_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_topics" VALIDATE CONSTRAINT "conversation_topics_slack_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "conversation_topics_floor_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "conversation_topics_floor_uniq" ON "conversation_topics" USING btree ("conversation_id") WHERE "conversation_topics"."floor";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "conversation_topics_session_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "conversation_topics_session_uniq" ON "conversation_topics" USING btree ("session_id") WHERE "conversation_topics"."session_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "conversation_message_threads" (
	"message_id" uuid NOT NULL,
	"floor_topic_id" uuid NOT NULL,
	"topic_id" uuid NOT NULL,
	"placed_by" text NOT NULL,
	"placed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"moved_at" timestamp with time zone,
	"session_turn" integer,
	"undo_turn" integer,
	CONSTRAINT "conversation_message_threads_pkey" PRIMARY KEY("message_id","topic_id"),
	CONSTRAINT "conversation_message_threads_floor_fk" FOREIGN KEY ("floor_topic_id") REFERENCES "public"."conversation_topics"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "conversation_message_threads_topic_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."conversation_topics"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "conversation_message_threads_placed_by_check" CHECK ("conversation_message_threads"."placed_by" IN ('agent','person')),
	CONSTRAINT "conversation_message_threads_apart_check" CHECK ("conversation_message_threads"."floor_topic_id" <> "conversation_message_threads"."topic_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "conversation_topic_summaries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"topic_id" uuid NOT NULL,
	"text" text NOT NULL,
	"from_at" timestamp with time zone NOT NULL,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_topic_summaries_topic_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."conversation_topics"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "conversation_topic_summaries_text_check" CHECK (char_length("conversation_topic_summaries"."text") BETWEEN 1 AND 6000)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "conversation_topic_summary_sources" (
	"summary_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"slack_ts" text DEFAULT '' NOT NULL,
	"slack_team_id" text,
	"slack_channel_id" text,
	CONSTRAINT "conversation_topic_summary_sources_pkey" PRIMARY KEY("summary_id","message_id","slack_ts"),
	CONSTRAINT "conversation_topic_summary_sources_summary_fk" FOREIGN KEY ("summary_id") REFERENCES "public"."conversation_topic_summaries"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "conversation_topic_summary_sources_slack_check" CHECK (("conversation_topic_summary_sources"."slack_ts" = '' AND "conversation_topic_summary_sources"."slack_team_id" IS NULL AND "conversation_topic_summary_sources"."slack_channel_id" IS NULL) OR ("conversation_topic_summary_sources"."slack_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$' AND "conversation_topic_summary_sources"."slack_team_id" IS NOT NULL AND "conversation_topic_summary_sources"."slack_channel_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_message_threads_topic_idx" ON "conversation_message_threads" USING btree ("topic_id","placed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_message_threads_floor_idx" ON "conversation_message_threads" USING btree ("floor_topic_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_topic_summaries_topic_idx" ON "conversation_topic_summaries" USING btree ("topic_id","from_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_topic_summary_sources_message_idx" ON "conversation_topic_summary_sources" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_topic_summary_sources_slack_idx" ON "conversation_topic_summary_sources" USING btree ("slack_team_id","slack_channel_id","slack_ts") WHERE "conversation_topic_summary_sources"."slack_ts" <> '';--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_conversation_reply_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" ADD CONSTRAINT "slack_outbox_conversation_reply_check" CHECK ((("slack_outbox"."kind" IN ('conversation_reply', 'task_proposal', 'routine_proposal', 'channel_introduction')) = ("slack_outbox"."conversation_turn_id" IS NOT NULL) OR "slack_outbox"."kind" = 'channel_introduction') AND ("slack_outbox"."kind" NOT IN ('conversation_reply', 'task_proposal', 'routine_proposal') OR ("slack_outbox"."session_id" IS NULL AND "slack_outbox"."session_link_id" IS NULL AND ("slack_outbox"."thread_ts" <> '' OR "slack_outbox"."body" @> '{"in_talk": true}'::jsonb))) AND ("slack_outbox"."kind" <> 'channel_introduction' OR ("slack_outbox"."session_id" IS NULL AND "slack_outbox"."session_link_id" IS NULL AND "slack_outbox"."thread_ts" = ''))) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_conversation_reply_check";--> statement-breakpoint
-- The image before this one gives a web message's topic the thread its Slack
-- post opened. A talk has a channel and no thread.
CREATE OR REPLACE FUNCTION conversation_topics_keep_floor() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.slack_thread_ts := NULL;
  NEW.slack_placed_at := now();
  RETURN NEW;
END
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS conversation_topics_keep_floor ON conversation_topics;--> statement-breakpoint
CREATE TRIGGER conversation_topics_keep_floor
BEFORE UPDATE OF slack_thread_ts ON conversation_topics
FOR EACH ROW WHEN (NEW.floor AND NEW.slack_thread_ts IS NOT NULL)
EXECUTE FUNCTION conversation_topics_keep_floor();
