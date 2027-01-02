CREATE TABLE "assistant_drafts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"from_session_id" uuid NOT NULL,
	"from_turn_sequence" integer NOT NULL,
	"to_agent_id" uuid,
	"to_session_id" uuid,
	"to_turn_sequence" integer,
	"text_hash" text NOT NULL,
	"name_hash" text NOT NULL,
	"readers_hash" text NOT NULL,
	"readers" jsonb,
	"state" text DEFAULT 'open' NOT NULL,
	"asked_by_user_id" uuid NOT NULL,
	"asked_auth" jsonb,
	"request_id" text,
	"reached_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"told_at" timestamp with time zone,
	"look_again_at" timestamp with time zone,
	CONSTRAINT "assistant_drafts_state_check" CHECK ("assistant_drafts"."state" IN ('open', 'sent', 'changed', 'refused')),
	CONSTRAINT "assistant_drafts_sent_check" CHECK (CASE "assistant_drafts"."state"
        WHEN 'sent' THEN num_nonnulls("assistant_drafts"."sent_at", "assistant_drafts"."to_session_id", "assistant_drafts"."to_turn_sequence") = 3
        ELSE num_nonnulls("assistant_drafts"."sent_at", "assistant_drafts"."to_turn_sequence", "assistant_drafts"."told_at") = 0
          AND num_nonnulls("assistant_drafts"."to_agent_id", "assistant_drafts"."to_session_id") = 1
      END)
);
--> statement-breakpoint
ALTER TABLE "assistant_drafts" ADD CONSTRAINT "assistant_drafts_from_session_id_sessions_id_fk" FOREIGN KEY ("from_session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_drafts" ADD CONSTRAINT "assistant_drafts_to_session_id_sessions_id_fk" FOREIGN KEY ("to_session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_drafts" ADD CONSTRAINT "assistant_drafts_asked_by_user_id_users_id_fk" FOREIGN KEY ("asked_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_drafts_from_idx" ON "assistant_drafts" USING btree ("from_session_id","from_turn_sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "assistant_drafts_turn_uniq" ON "assistant_drafts" USING btree ("to_session_id","to_turn_sequence") WHERE "assistant_drafts"."to_turn_sequence" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "assistant_drafts_untold_idx" ON "assistant_drafts" USING btree ("sent_at") WHERE "assistant_drafts"."to_agent_id" IS NOT NULL AND "assistant_drafts"."state" = 'sent' AND "assistant_drafts"."told_at" IS NULL;