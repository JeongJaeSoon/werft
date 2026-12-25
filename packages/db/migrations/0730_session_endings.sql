-- Hand-written: this comment and the lock timeout. Two new, empty tables: a
-- session a person ended while its execution was still bound, and whom they
-- were told of it. An image from before writes neither and reads neither.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "session_ending_notices" (
	"receipt_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"asked_as" text NOT NULL,
	"way" text NOT NULL,
	"told_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone,
	CONSTRAINT "session_ending_notices_receipt_id_user_id_pk" PRIMARY KEY("receipt_id","user_id"),
	CONSTRAINT "session_ending_notices_check" CHECK ("session_ending_notices"."asked_as" IN ('requester', 'agent_admin', 'workspace_admin') AND "session_ending_notices"."way" IN ('slack', 'inbox'))
);
--> statement-breakpoint
CREATE TABLE "session_endings" (
	"receipt_id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"turn_id" bigint,
	"open_push_ids" uuid[] NOT NULL,
	"work" jsonb,
	"gone_at" timestamp with time zone,
	"told_at" timestamp with time zone,
	"next_look_at" timestamp with time zone DEFAULT now(),
	"read_due_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "session_ending_notices" ADD CONSTRAINT "session_ending_notices_receipt_id_session_endings_receipt_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."session_endings"("receipt_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_endings" ADD CONSTRAINT "session_endings_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "session_ending_notices_inbox_idx" ON "session_ending_notices" USING btree ("user_id") WHERE "session_ending_notices"."seen_at" IS NULL;--> statement-breakpoint
CREATE INDEX "session_endings_session_idx" ON "session_endings" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "session_endings_look_idx" ON "session_endings" USING btree ("next_look_at") WHERE "session_endings"."next_look_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "session_endings_read_idx" ON "session_endings" USING btree ("read_due_at") WHERE "session_endings"."read_due_at" IS NOT NULL;--> statement-breakpoint
RESET lock_timeout;