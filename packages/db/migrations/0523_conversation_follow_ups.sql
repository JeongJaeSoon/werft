-- Follow-ups an agent's turns set, one pending per thread. The foreign keys
-- lock agents, conversations, topics and turns while added; writes to those
-- would queue behind a wait on another session's lock, so the wait ends, and
-- the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "conversation_follow_ups" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"topic_id" uuid NOT NULL,
	"armed_turn_id" uuid NOT NULL,
	"asked_by_kind" text NOT NULL,
	"asked_by_id" text NOT NULL,
	"source_ts" text NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"note" text,
	"state" text NOT NULL,
	"end_reason" text,
	"ended_by_user_id" uuid,
	"woken_turn_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "conversation_follow_ups_state_check" CHECK ("conversation_follow_ups"."state" IN ('pending','woken','cancelled','replaced','dropped')),
	CONSTRAINT "conversation_follow_ups_end_reason_check" CHECK ("conversation_follow_ups"."end_reason" IS NULL OR "conversation_follow_ups"."end_reason" IN ('cancelled_by_person','cancelled_by_agent','arming_turn_unfinished','source_deleted','agent_stopped','no_admin','channel_unreachable','conversation_off','budget_refused','waits_for_person','server_down')),
	CONSTRAINT "conversation_follow_ups_asked_by_check" CHECK ("conversation_follow_ups"."asked_by_kind" IN ('user', 'slack_user') AND char_length("conversation_follow_ups"."asked_by_id") BETWEEN 1 AND 128),
	CONSTRAINT "conversation_follow_ups_source_check" CHECK ("conversation_follow_ups"."source_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$'),
	CONSTRAINT "conversation_follow_ups_note_check" CHECK ("conversation_follow_ups"."note" IS NULL OR char_length("conversation_follow_ups"."note") BETWEEN 1 AND 4000),
	CONSTRAINT "conversation_follow_ups_shape_check" CHECK ("conversation_follow_ups"."due_at" > "conversation_follow_ups"."created_at"
        AND ("conversation_follow_ups"."ended_by_user_id" IS NULL OR "conversation_follow_ups"."end_reason" IS NOT DISTINCT FROM 'cancelled_by_person')
        AND CASE "conversation_follow_ups"."state"
        WHEN 'pending' THEN "conversation_follow_ups"."note" IS NOT NULL AND "conversation_follow_ups"."end_reason" IS NULL AND "conversation_follow_ups"."ended_at" IS NULL
        WHEN 'woken' THEN "conversation_follow_ups"."note" IS NULL AND "conversation_follow_ups"."end_reason" IS NULL AND "conversation_follow_ups"."ended_at" IS NOT NULL AND "conversation_follow_ups"."woken_turn_id" IS NOT NULL
        WHEN 'replaced' THEN "conversation_follow_ups"."note" IS NULL AND "conversation_follow_ups"."end_reason" IS NULL AND "conversation_follow_ups"."ended_at" IS NOT NULL
        WHEN 'cancelled' THEN "conversation_follow_ups"."note" IS NULL AND "conversation_follow_ups"."end_reason" IS NOT NULL AND "conversation_follow_ups"."end_reason" IN ('cancelled_by_person', 'cancelled_by_agent') AND "conversation_follow_ups"."ended_at" IS NOT NULL
        ELSE "conversation_follow_ups"."note" IS NULL AND "conversation_follow_ups"."end_reason" IS NOT NULL AND "conversation_follow_ups"."end_reason" NOT IN ('cancelled_by_person', 'cancelled_by_agent') AND "conversation_follow_ups"."ended_at" IS NOT NULL
      END)
);
--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" ADD CONSTRAINT "conversation_follow_ups_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" ADD CONSTRAINT "conversation_follow_ups_conversation_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" ADD CONSTRAINT "conversation_follow_ups_topic_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."conversation_topics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" ADD CONSTRAINT "conversation_follow_ups_armed_turn_fk" FOREIGN KEY ("armed_turn_id") REFERENCES "public"."conversation_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_follow_ups" ADD CONSTRAINT "conversation_follow_ups_woken_turn_fk" FOREIGN KEY ("woken_turn_id") REFERENCES "public"."conversation_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_follow_ups_pending_uniq" ON "conversation_follow_ups" USING btree ("agent_id","topic_id") WHERE "conversation_follow_ups"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "conversation_follow_ups_due_idx" ON "conversation_follow_ups" USING btree ("due_at") WHERE "conversation_follow_ups"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "conversation_follow_ups_armed_turn_idx" ON "conversation_follow_ups" USING btree ("armed_turn_id");--> statement-breakpoint
CREATE INDEX "conversation_follow_ups_woken_turn_idx" ON "conversation_follow_ups" USING btree ("woken_turn_id");--> statement-breakpoint
CREATE INDEX "conversation_follow_ups_agent_idx" ON "conversation_follow_ups" USING btree ("agent_id","created_at");--> statement-breakpoint
RESET lock_timeout;