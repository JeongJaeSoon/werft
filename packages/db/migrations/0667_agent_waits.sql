-- What an agent hangs on to carry on once something outside happens.
-- A new table. The foreign keys lock agents, sessions and conversation rows
-- while added; writes to those would queue behind a wait on another
-- session's lock, so the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "agent_waits" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"session_id" uuid,
	"topic_id" uuid,
	"armed_turn_id" uuid,
	"target_kind" text NOT NULL,
	"repository_id" text,
	"pull_request_number" integer,
	"slack_thread_key" text,
	"baseline" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"note" text,
	"state" text NOT NULL,
	"asked_by_kind" text NOT NULL,
	"asked_by_id" text NOT NULL,
	"told_at" timestamp with time zone,
	"failure_shapes" text[] DEFAULT '{}'::text[] NOT NULL,
	"held_reason" text,
	"held_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"wake_count" integer DEFAULT 0 NOT NULL,
	"woken_at" timestamp with time zone,
	"next_check_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	CONSTRAINT "agent_waits_state_check" CHECK ("agent_waits"."state" IN ('waiting','waking','held','ended')),
	CONSTRAINT "agent_waits_target_kind_check" CHECK ("agent_waits"."target_kind" IN ('pr_checks','pr_review','pr_merged','slack_reply')),
	CONSTRAINT "agent_waits_held_reason_check" CHECK ("agent_waits"."held_reason" IS NULL OR "agent_waits"."held_reason" IN ('same_failure','budget','work_stopped')),
	CONSTRAINT "agent_waits_end_reason_check" CHECK ("agent_waits"."end_reason" IS NULL OR "agent_waits"."end_reason" IN ('done','expired','cancelled_by_person','cancelled_by_agent','place_gone')),
	CONSTRAINT "agent_waits_place_check" CHECK (("agent_waits"."session_id" IS NOT NULL AND "agent_waits"."topic_id" IS NULL AND "agent_waits"."armed_turn_id" IS NULL)
        OR ("agent_waits"."session_id" IS NULL AND "agent_waits"."topic_id" IS NOT NULL AND "agent_waits"."armed_turn_id" IS NOT NULL)),
	CONSTRAINT "agent_waits_target_check" CHECK (CASE
        WHEN "agent_waits"."target_kind" IN ('pr_checks', 'pr_review', 'pr_merged')
          THEN "agent_waits"."repository_id" IS NOT NULL AND char_length("agent_waits"."repository_id") BETWEEN 1 AND 256
            AND "agent_waits"."pull_request_number" IS NOT NULL AND "agent_waits"."pull_request_number" > 0
            AND "agent_waits"."slack_thread_key" IS NULL
        WHEN "agent_waits"."target_kind" = 'slack_reply'
          THEN "agent_waits"."slack_thread_key" IS NOT NULL AND char_length("agent_waits"."slack_thread_key") BETWEEN 1 AND 256
            AND "agent_waits"."repository_id" IS NULL AND "agent_waits"."pull_request_number" IS NULL
      END),
	CONSTRAINT "agent_waits_baseline_check" CHECK (jsonb_typeof("agent_waits"."baseline") = 'object'),
	CONSTRAINT "agent_waits_note_check" CHECK ("agent_waits"."note" IS NULL OR char_length("agent_waits"."note") BETWEEN 1 AND 4000),
	CONSTRAINT "agent_waits_asked_by_check" CHECK ("agent_waits"."asked_by_kind" IN ('user', 'slack_user') AND char_length("agent_waits"."asked_by_id") BETWEEN 1 AND 128),
	CONSTRAINT "agent_waits_failure_shapes_check" CHECK (cardinality("agent_waits"."failure_shapes") <= 5
        AND (cardinality("agent_waits"."failure_shapes") = 0 OR array_to_string("agent_waits"."failure_shapes", ',') ~ '^[0-9a-f]{64}(,[0-9a-f]{64})*$')),
	CONSTRAINT "agent_waits_wake_count_check" CHECK ("agent_waits"."wake_count" >= 0),
	CONSTRAINT "agent_waits_expiry_check" CHECK ("agent_waits"."expires_at" > "agent_waits"."created_at"),
	CONSTRAINT "agent_waits_held_check" CHECK (("agent_waits"."held_reason" IS NULL) = ("agent_waits"."held_at" IS NULL)
        AND ("agent_waits"."state" <> 'held' OR "agent_waits"."held_reason" IS NOT NULL)),
	CONSTRAINT "agent_waits_ended_check" CHECK (CASE "agent_waits"."state"
        WHEN 'ended' THEN "agent_waits"."end_reason" IS NOT NULL AND "agent_waits"."ended_at" IS NOT NULL AND "agent_waits"."note" IS NULL
        ELSE "agent_waits"."end_reason" IS NULL AND "agent_waits"."ended_at" IS NULL
      END)
);
--> statement-breakpoint
ALTER TABLE "agent_waits" ADD CONSTRAINT "agent_waits_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_waits" ADD CONSTRAINT "agent_waits_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_waits" ADD CONSTRAINT "agent_waits_topic_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."conversation_topics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_waits" ADD CONSTRAINT "agent_waits_armed_turn_fk" FOREIGN KEY ("armed_turn_id") REFERENCES "public"."conversation_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_waits_open_pull_request_uniq" ON "agent_waits" USING btree (coalesce("session_id", "topic_id"),"target_kind","repository_id","pull_request_number") WHERE "agent_waits"."state" <> 'ended' AND "agent_waits"."repository_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_waits_open_thread_uniq" ON "agent_waits" USING btree (coalesce("session_id", "topic_id"),"slack_thread_key") WHERE "agent_waits"."state" <> 'ended' AND "agent_waits"."slack_thread_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "agent_waits_next_check_idx" ON "agent_waits" USING btree ("next_check_at") WHERE "agent_waits"."state" <> 'ended';--> statement-breakpoint
CREATE INDEX "agent_waits_session_idx" ON "agent_waits" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "agent_waits_topic_idx" ON "agent_waits" USING btree ("topic_id");--> statement-breakpoint
CREATE INDEX "agent_waits_armed_turn_idx" ON "agent_waits" USING btree ("armed_turn_id");--> statement-breakpoint
CREATE INDEX "agent_waits_agent_idx" ON "agent_waits" USING btree ("workspace_id","agent_id","created_at");--> statement-breakpoint
RESET lock_timeout;