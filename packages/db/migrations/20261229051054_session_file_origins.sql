-- Checkpoints and sessions are written all the time and their writers would
-- queue behind the locks taken here, so the wait ends and the migration is
-- run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "session_file_origins" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "session_file_origins_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"session_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"team_id" text,
	"channel_id" text,
	"ts" text,
	"scope" text NOT NULL,
	"outputs" integer[],
	"file_id" text,
	"file_sha256" text,
	CONSTRAINT "session_file_origins_uniq" UNIQUE NULLS NOT DISTINCT("session_id","scope","team_id","channel_id","ts","file_id","file_sha256"),
	CONSTRAINT "session_file_origins_scope_check" CHECK ("session_file_origins"."scope" IN ('known','handed','handed_later','copied','given','sent')),
	CONSTRAINT "session_file_origins_message_check" CHECK (num_nulls("session_file_origins"."team_id", "session_file_origins"."channel_id", "session_file_origins"."ts") IN (0, 3)),
	CONSTRAINT "session_file_origins_file_check" CHECK (("session_file_origins"."file_sha256" IS NOT NULL) = ("session_file_origins"."scope" IN ('given', 'sent')) AND ("session_file_origins"."file_id" IS NOT NULL) = ("session_file_origins"."scope" = 'given'))
);
--> statement-breakpoint
ALTER TABLE "checkpoints" ADD COLUMN "changed_outputs" jsonb;--> statement-breakpoint
ALTER TABLE "session_file_origins" ADD CONSTRAINT "session_file_origins_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_file_origins" ADD CONSTRAINT "session_file_origins_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "session_file_origins_message_idx" ON "session_file_origins" USING btree ("workspace_id","team_id","channel_id","ts") WHERE "session_file_origins"."ts" IS NOT NULL;--> statement-breakpoint
RESET lock_timeout;