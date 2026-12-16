-- The repository places an agent's own turn read, by place alone; they go
-- with their turn. The foreign key locks conversation turns while added;
-- writes to those would queue behind a wait on another session's lock, so
-- the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "conversation_turn_repository_reads" (
	"turn_id" uuid NOT NULL,
	"repository" text NOT NULL,
	"kind" text NOT NULL,
	"path" text,
	"number" bigint,
	"commit_sha" text,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_turn_repository_reads_place_key" UNIQUE NULLS NOT DISTINCT("turn_id","repository","kind","path","number","commit_sha"),
	CONSTRAINT "conversation_turn_repository_reads_kind_check" CHECK ("conversation_turn_repository_reads"."kind" IN ('tree','file','pull_request','ci_status','ci_log')),
	CONSTRAINT "conversation_turn_repository_reads_place_check" CHECK (char_length("conversation_turn_repository_reads"."repository") BETWEEN 1 AND 128
        AND ("conversation_turn_repository_reads"."path" IS NULL OR char_length("conversation_turn_repository_reads"."path") <= 1024)
        AND ("conversation_turn_repository_reads"."number" IS NULL OR "conversation_turn_repository_reads"."number" > 0)
        AND ("conversation_turn_repository_reads"."commit_sha" IS NULL OR "conversation_turn_repository_reads"."commit_sha" ~ '^[0-9a-f]{40}$')),
	CONSTRAINT "conversation_turn_repository_reads_shape_check" CHECK (CASE "conversation_turn_repository_reads"."kind"
        WHEN 'tree' THEN "conversation_turn_repository_reads"."path" IS NOT NULL AND "conversation_turn_repository_reads"."number" IS NULL AND "conversation_turn_repository_reads"."commit_sha" IS NOT NULL
        WHEN 'file' THEN "conversation_turn_repository_reads"."path" IS NOT NULL AND "conversation_turn_repository_reads"."path" <> '' AND "conversation_turn_repository_reads"."number" IS NULL AND "conversation_turn_repository_reads"."commit_sha" IS NOT NULL
        WHEN 'pull_request' THEN "conversation_turn_repository_reads"."path" IS DISTINCT FROM '' AND "conversation_turn_repository_reads"."number" IS NOT NULL AND "conversation_turn_repository_reads"."commit_sha" IS NULL
        WHEN 'ci_status' THEN "conversation_turn_repository_reads"."path" IS NULL AND num_nonnulls("conversation_turn_repository_reads"."number", "conversation_turn_repository_reads"."commit_sha") = 1
        ELSE "conversation_turn_repository_reads"."path" IS NULL AND "conversation_turn_repository_reads"."number" IS NOT NULL AND "conversation_turn_repository_reads"."commit_sha" IS NULL
      END)
);
--> statement-breakpoint
ALTER TABLE "conversation_turn_repository_reads" ADD CONSTRAINT "conversation_turn_repository_reads_turn_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."conversation_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
RESET lock_timeout;