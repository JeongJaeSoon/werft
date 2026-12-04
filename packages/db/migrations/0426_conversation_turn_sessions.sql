CREATE TABLE "conversation_turn_sessions" (
	"turn_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_turn_sessions_turn_id_session_id_pk" PRIMARY KEY("turn_id","session_id")
);
--> statement-breakpoint
-- Both foreign keys hold a share row exclusive lock on their parent until
-- the migration commits; the new table is empty, so the checks are instant.
-- A row goes with its turn or its session: a conversation's records delete
-- takes its turns, and a deleted session takes its row along.
ALTER TABLE "conversation_turn_sessions" ADD CONSTRAINT "conversation_turn_sessions_turn_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."conversation_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_turn_sessions" ADD CONSTRAINT "conversation_turn_sessions_session_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_turn_sessions_session_uniq" ON "conversation_turn_sessions" USING btree ("session_id");