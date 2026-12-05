CREATE TABLE "memory_dropped_paths" (
	"session_id" uuid NOT NULL,
	"path" text NOT NULL,
	"handed_attempt_id" text,
	"more" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_dropped_paths_pk" PRIMARY KEY("session_id","path"),
	CONSTRAINT "memory_dropped_paths_more_check" CHECK (("memory_dropped_paths"."path" = '') = ("memory_dropped_paths"."more" IS NOT NULL) AND ("memory_dropped_paths"."more" IS NULL OR "memory_dropped_paths"."more" >= 0))
);
--> statement-breakpoint
ALTER TABLE "memory_dropped_paths" ADD CONSTRAINT "memory_dropped_paths_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;