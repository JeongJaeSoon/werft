-- migrate:no-transaction
-- The note an agent keeps of its work, what a stop waits on and who asked it,
-- and the files attached to a Slack post. The new columns are nullable or have
-- a constant default, so no row is rewritten. The ALTERs would queue writers
-- behind them while they wait on another session's lock, so that wait ends.
-- The two indexes are on tables that grow, so they are built without blocking
-- writes. Every statement may run again after a failure part way.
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
ALTER TABLE "session_stops" ADD COLUMN IF NOT EXISTS "waits" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "session_stops" ADD COLUMN IF NOT EXISTS "asked_by" uuid;--> statement-breakpoint
ALTER TABLE "slack_post_authors" ADD COLUMN IF NOT EXISTS "files" jsonb;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_foot_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_foot_idx" ON "slack_outbox" USING btree ("settle_next_at") WHERE "slack_outbox"."kind" = 'reply' AND "slack_outbox"."status" = 'sent' AND ("slack_outbox"."settle_state" = 'due' OR "slack_outbox"."settle_uncertain_latest_at" IS NOT NULL OR "slack_outbox"."settle_rendered" LIKE 'foot:wait:%');--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "slack_post_authors_files_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_post_authors_files_idx" ON "slack_post_authors" USING gin ("files" jsonb_path_ops) WHERE "slack_post_authors"."files" IS NOT NULL;
