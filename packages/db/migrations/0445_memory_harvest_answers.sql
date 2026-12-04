-- What each harvest request was answered, so that the same request sent
-- again, its answer lost, is answered the same and writes nothing. A new
-- table: nothing reads it before this migration, and a control host from
-- before it never writes it.
CREATE TABLE "memory_harvest_answers" (
	"session_id" uuid NOT NULL,
	"turn_id" bigint NOT NULL,
	"request_sha256" text NOT NULL,
	"answer" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_harvest_answers_pk" PRIMARY KEY("session_id","turn_id","request_sha256"),
	CONSTRAINT "memory_harvest_answers_sha256_check" CHECK ("memory_harvest_answers"."request_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "memory_harvest_answers" ADD CONSTRAINT "memory_harvest_answers_session_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;