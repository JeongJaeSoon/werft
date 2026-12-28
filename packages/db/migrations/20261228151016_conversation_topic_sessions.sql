CREATE TABLE "conversation_topic_sessions" (
	"topic_id" uuid PRIMARY KEY NOT NULL,
	"turn_id" uuid NOT NULL,
	"runtime_id" uuid NOT NULL,
	"sources" jsonb,
	"internal" boolean NOT NULL,
	"basis" text NOT NULL,
	"instructions_digest" text NOT NULL,
	"instructions_sure" boolean NOT NULL,
	"handed_out_at" timestamp with time zone NOT NULL,
	CONSTRAINT "conversation_topic_sessions_digest_check" CHECK ("conversation_topic_sessions"."basis" ~ '^[0-9a-f]{64}$' AND "conversation_topic_sessions"."instructions_digest" ~ '^([0-9a-f]{64})?$')
);
--> statement-breakpoint
ALTER TABLE "conversation_topic_sessions" ADD CONSTRAINT "conversation_topic_sessions_turn_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."conversation_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_topic_sessions_turn_idx" ON "conversation_topic_sessions" USING btree ("turn_id");--> statement-breakpoint
CREATE INDEX "conversation_topic_sessions_handed_out_idx" ON "conversation_topic_sessions" USING btree ("handed_out_at");