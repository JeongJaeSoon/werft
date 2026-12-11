-- Task proposals and the Slack messages each came from, by place alone. A
-- proposal goes with its turn: the only delete of turns takes a
-- conversation's records whole. The foreign keys lock agents, sessions and
-- conversation turns while added; writes to those would queue behind a wait
-- on another session's lock, so the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "task_proposal_sources" (
	"proposal_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"team_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"ts" text NOT NULL,
	CONSTRAINT "task_proposal_sources_pkey" PRIMARY KEY("proposal_id","team_id","channel_id","ts"),
	CONSTRAINT "task_proposal_sources_slack_check" CHECK ("task_proposal_sources"."team_id" ~ '^[A-Za-z0-9_-]{1,64}$' AND "task_proposal_sources"."channel_id" ~ '^[A-Za-z0-9_-]{1,64}$' AND "task_proposal_sources"."ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$')
);
--> statement-breakpoint
CREATE TABLE "task_proposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"topic_id" uuid NOT NULL,
	"turn_id" uuid NOT NULL,
	"source_ts" text NOT NULL,
	"draft" jsonb NOT NULL,
	"state" text NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"started_by_user_id" uuid,
	"started_at" timestamp with time zone,
	"started_session_id" uuid,
	"ended_at" timestamp with time zone,
	"sources_overflow" boolean DEFAULT false NOT NULL,
	CONSTRAINT "task_proposals_turn_uniq" UNIQUE("turn_id"),
	CONSTRAINT "task_proposals_state_check" CHECK ("task_proposals"."state" IN ('open','started','expired','withdrawn')),
	CONSTRAINT "task_proposals_source_check" CHECK ("task_proposals"."source_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$'),
	CONSTRAINT "task_proposals_shape_check" CHECK ("task_proposals"."expires_at" > "task_proposals"."opened_at" AND CASE "task_proposals"."state"
        WHEN 'open' THEN "task_proposals"."started_by_user_id" IS NULL AND "task_proposals"."started_at" IS NULL AND "task_proposals"."started_session_id" IS NULL AND "task_proposals"."ended_at" IS NULL
        WHEN 'started' THEN "task_proposals"."started_by_user_id" IS NOT NULL AND "task_proposals"."started_at" IS NOT NULL AND "task_proposals"."ended_at" IS NULL
        ELSE "task_proposals"."started_by_user_id" IS NULL AND "task_proposals"."started_at" IS NULL AND "task_proposals"."started_session_id" IS NULL AND "task_proposals"."ended_at" IS NOT NULL
      END)
);
--> statement-breakpoint
ALTER TABLE "task_proposal_sources" ADD CONSTRAINT "task_proposal_sources_proposal_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."task_proposals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD CONSTRAINT "task_proposals_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD CONSTRAINT "task_proposals_conversation_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD CONSTRAINT "task_proposals_topic_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."conversation_topics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD CONSTRAINT "task_proposals_turn_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."conversation_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD CONSTRAINT "task_proposals_session_fk" FOREIGN KEY ("started_session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_proposal_sources_message_idx" ON "task_proposal_sources" USING btree ("workspace_id","team_id","channel_id","ts");--> statement-breakpoint
CREATE INDEX "task_proposals_topic_idx" ON "task_proposals" USING btree ("topic_id");--> statement-breakpoint
CREATE INDEX "task_proposals_open_expiry_idx" ON "task_proposals" USING btree ("expires_at") WHERE "task_proposals"."state" = 'open';--> statement-breakpoint
RESET lock_timeout;