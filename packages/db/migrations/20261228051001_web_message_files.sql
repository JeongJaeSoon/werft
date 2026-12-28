-- migrate:no-transaction
-- Files in the console: those a person uploads to go with a message, those an
-- agent hands over in a session with no Slack thread (`link_id` null, which an
-- image before this one never picks up, as `next_at` is null too), and why a
-- DM message's task did not open.
--
-- The new column has no default and the other loses its NOT NULL, so no row is
-- rewritten and none is backfilled. The ALTERs and the foreign key would queue
-- writers behind them while they wait on another session's lock, so that wait
-- ends. Every statement may run again after a failure part way.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "message_files" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"input_id" uuid,
	"session_id" uuid,
	"turn_sequence" integer,
	"position" integer,
	"stored_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_files_turn_check" CHECK (("message_files"."session_id" IS NULL) = ("message_files"."turn_sequence" IS NULL) AND ("message_files"."stored_at" IS NULL OR "message_files"."session_id" IS NOT NULL)),
	CONSTRAINT "message_files_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_files_session_idx" ON "message_files" USING btree ("session_id") WHERE "message_files"."session_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_files_input_idx" ON "message_files" USING btree ("input_id") WHERE "message_files"."input_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_files_unsent_idx" ON "message_files" USING btree ("created_at") WHERE "message_files"."session_id" IS NULL AND "message_files"."input_id" IS NULL;--> statement-breakpoint
ALTER TABLE "session_sent_files" ALTER COLUMN "link_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN IF NOT EXISTS "task_refused" text;--> statement-breakpoint
RESET lock_timeout;
