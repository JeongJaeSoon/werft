CREATE TABLE "session_pushes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"session_id" uuid NOT NULL,
	"turn_sequence" integer,
	"request_id" text NOT NULL,
	"actor" jsonb NOT NULL,
	"repository_id" text NOT NULL,
	"ref" text NOT NULL,
	"previous_commit" text,
	"commit" text,
	"state" text DEFAULT 'sent' NOT NULL,
	"reason" text,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "session_pushes_state_check" CHECK ("session_pushes"."state" IN ('sent','pushed','refused') AND ("session_pushes"."state" = 'sent') = ("session_pushes"."ended_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "session_pushes" ADD CONSTRAINT "session_pushes_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "session_pushes_session_idx" ON "session_pushes" USING btree ("session_id","sent_at");--> statement-breakpoint
CREATE INDEX "session_pushes_ref_idx" ON "session_pushes" USING btree ("session_id","repository_id","ref");