-- The foreign keys and the new column would queue writers behind them while
-- they wait on another session's lock, so that wait ends and the migration is
-- run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "routine_cards" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"act" text NOT NULL,
	"subject" text NOT NULL,
	"routine_id" uuid,
	"session_id" uuid,
	"turn_sequence" integer,
	"topic_id" uuid,
	"turn_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"before" jsonb,
	"revision" integer,
	"changes" jsonb NOT NULL,
	"target" jsonb,
	"channel_id" text NOT NULL,
	"thread_ts" text,
	"closed_to_guests" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by_user_id" uuid,
	"decided_at" timestamp with time zone,
	CONSTRAINT "routine_cards_place_check" CHECK (("routine_cards"."session_id" IS NULL) = ("routine_cards"."turn_sequence" IS NULL) AND ("routine_cards"."topic_id" IS NULL) = ("routine_cards"."turn_id" IS NULL) AND num_nonnulls("routine_cards"."session_id", "routine_cards"."topic_id") = 1),
	CONSTRAINT "routine_cards_value_check" CHECK ("routine_cards"."act" IN ('make','change','stop','run_now','resume') AND ("routine_cards"."act" = 'make') = ("routine_cards"."before" IS NULL) AND ("routine_cards"."act" = 'make') = ("routine_cards"."revision" IS NULL) AND ("routine_cards"."act" = 'make') = ("routine_cards"."target" IS NOT NULL) AND ("routine_cards"."act" = 'make' OR "routine_cards"."routine_id" IS NOT NULL) AND ("routine_cards"."decided_at" IS NULL) = ("routine_cards"."decided_by_user_id" IS NULL) AND "routine_cards"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN "stop_asked_session_ids" uuid[];--> statement-breakpoint
ALTER TABLE "routine_cards" ADD CONSTRAINT "routine_cards_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_cards" ADD CONSTRAINT "routine_cards_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_cards" ADD CONSTRAINT "routine_cards_routine_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."routines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_cards" ADD CONSTRAINT "routine_cards_topic_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."conversation_topics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_cards" ADD CONSTRAINT "routine_cards_turn_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."conversation_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "routine_cards_open_uniq" ON "routine_cards" USING btree (coalesce("session_id", "topic_id"),"subject") WHERE "routine_cards"."decided_at" IS NULL;--> statement-breakpoint
CREATE INDEX "routine_cards_session_idx" ON "routine_cards" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "routine_cards_topic_idx" ON "routine_cards" USING btree ("topic_id");--> statement-breakpoint
CREATE INDEX "routine_cards_turn_idx" ON "routine_cards" USING btree ("turn_id");--> statement-breakpoint
RESET lock_timeout;