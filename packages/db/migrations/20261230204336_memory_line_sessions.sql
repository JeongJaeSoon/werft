-- The ALTERs and the foreign key would queue writers behind them while they
-- wait on another session's lock, so that wait ends and the migration is run
-- again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "memory_line_sessions" (
	"document_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"sessions" uuid[] NOT NULL,
	"lines" jsonb NOT NULL,
	CONSTRAINT "memory_line_sessions_pk" PRIMARY KEY("document_id","revision")
);
--> statement-breakpoint
ALTER TABLE "hidden_conversations" ADD COLUMN "delete_memory" boolean;--> statement-breakpoint
ALTER TABLE "memory_mounts" ADD COLUMN "left_out" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_line_sessions" ADD CONSTRAINT "memory_line_sessions_revision_fk" FOREIGN KEY ("document_id","revision") REFERENCES "public"."memory_revisions"("document_id","revision") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_line_sessions_sessions_idx" ON "memory_line_sessions" USING gin ("sessions");--> statement-breakpoint
RESET lock_timeout;
