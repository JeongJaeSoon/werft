CREATE TABLE "session_progress_notes" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"turn_sequence" integer NOT NULL,
	"plan" text,
	"now" text,
	"changed" text,
	"learned" text,
	"blocked_on" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_progress_notes_said_check" CHECK ("session_progress_notes"."plan" IS NOT NULL OR "session_progress_notes"."now" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "session_stops" ADD COLUMN "waits" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "session_stops" ADD COLUMN "asked_by" uuid;--> statement-breakpoint
ALTER TABLE "session_progress_notes" ADD CONSTRAINT "session_progress_notes_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "slack_outbox_foot_idx" ON "slack_outbox" USING btree ("settle_next_at") WHERE "slack_outbox"."kind" = 'reply' AND "slack_outbox"."status" = 'sent' AND ("slack_outbox"."settle_state" = 'due' OR "slack_outbox"."settle_uncertain_latest_at" IS NOT NULL OR "slack_outbox"."settle_rendered" LIKE 'foot:wait:%');