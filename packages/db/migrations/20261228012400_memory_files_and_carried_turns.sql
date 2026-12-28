CREATE TABLE "memory_moves" (
	"id" uuid PRIMARY KEY NOT NULL,
	"document_id" uuid NOT NULL,
	"from_folder_id" uuid,
	"to_folder_id" uuid,
	"revision" integer NOT NULL,
	"moved_by" uuid NOT NULL,
	"undoes" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session_carried_turns" (
	"session_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"from_session_id" uuid NOT NULL,
	"asked" text,
	"asked_by" text,
	"answered" text,
	"said_at" timestamp with time zone NOT NULL,
	"sources" jsonb,
	CONSTRAINT "session_carried_turns_session_id_position_pk" PRIMARY KEY("session_id","position")
);
--> statement-breakpoint
ALTER TABLE "memory_revisions" ADD COLUMN "removed" jsonb;--> statement-breakpoint
ALTER TABLE "session_cleanups" ADD COLUMN "share_scope" text;--> statement-breakpoint
ALTER TABLE "memory_moves" ADD CONSTRAINT "memory_moves_document_id_memory_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."memory_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_moves" ADD CONSTRAINT "memory_moves_from_folder_id_memory_folders_id_fk" FOREIGN KEY ("from_folder_id") REFERENCES "public"."memory_folders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_moves" ADD CONSTRAINT "memory_moves_to_folder_id_memory_folders_id_fk" FOREIGN KEY ("to_folder_id") REFERENCES "public"."memory_folders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_moves" ADD CONSTRAINT "memory_moves_moved_by_users_id_fk" FOREIGN KEY ("moved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_carried_turns" ADD CONSTRAINT "session_carried_turns_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_moves_document_idx" ON "memory_moves" USING btree ("document_id","created_at");--> statement-breakpoint
CREATE INDEX "session_carried_turns_from_idx" ON "session_carried_turns" USING btree ("from_session_id");--> statement-breakpoint
CREATE INDEX "session_carried_turns_sources_idx" ON "session_carried_turns" USING gin ("sources" jsonb_path_ops) WHERE "session_carried_turns"."sources" IS NOT NULL;