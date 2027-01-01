SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "memory_unsaved_files" (
	"session_id" uuid NOT NULL,
	"path" text NOT NULL,
	"folder_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"way" text,
	"lines" integer[] NOT NULL,
	"attempt_id" text NOT NULL,
	"told_turn" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_unsaved_files_pk" PRIMARY KEY("session_id","path"),
	CONSTRAINT "memory_unsaved_files_reason_check" CHECK ("memory_unsaved_files"."reason" IN ('path', 'size', 'file_count', 'folder_size', 'secret', 'variable_value', 'sources_overflow', 'source_deleted', 'check_failed', 'no_turn', 'other_agent', 'memory_off', 'memory_not_mounted', 'turn_not_read_write', 'held')),
	CONSTRAINT "memory_unsaved_files_way_check" CHECK ("memory_unsaved_files"."way" IN ('merged', 'held_apart')),
	CONSTRAINT "memory_unsaved_files_lines_check" CHECK (coalesce(array_ndims("memory_unsaved_files"."lines"), 1) = 1)
);
--> statement-breakpoint
ALTER TABLE "memory_unsaved_files" ADD CONSTRAINT "memory_unsaved_files_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_unsaved_files" ADD CONSTRAINT "memory_unsaved_files_folder_id_memory_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."memory_folders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_unsaved_files_folder_idx" ON "memory_unsaved_files" USING btree ("folder_id");