CREATE TABLE "memory_harvest_refusals" (
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"path" text NOT NULL,
	"body_sha256" text NOT NULL,
	"reason" text NOT NULL,
	"session_id" uuid,
	"turn_id" bigint,
	"first_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_harvest_refusals_pk" PRIMARY KEY("agent_id","path","body_sha256"),
	CONSTRAINT "memory_harvest_refusals_reason_check" CHECK ("memory_harvest_refusals"."reason" IN ('path', 'size', 'file_count', 'folder_size', 'secret', 'variable_value', 'sources_overflow', 'source_deleted', 'check_failed')),
	CONSTRAINT "memory_harvest_refusals_path_check" CHECK (char_length("memory_harvest_refusals"."path") BETWEEN 1 AND 200),
	CONSTRAINT "memory_harvest_refusals_sha256_check" CHECK ("memory_harvest_refusals"."body_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "memory_harvest_refusals" ADD CONSTRAINT "memory_harvest_refusals_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_harvest_refusals" ADD CONSTRAINT "memory_harvest_refusals_session_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_harvest_refusals_agent_last_at_idx" ON "memory_harvest_refusals" USING btree ("agent_id","last_at");--> statement-breakpoint
CREATE INDEX "memory_harvest_refusals_session_idx" ON "memory_harvest_refusals" USING btree ("session_id");