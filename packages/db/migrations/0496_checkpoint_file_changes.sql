-- What each checkpoint changed against its parent, counted by git when the
-- control plane verified its bundle: totals on the checkpoint row, up to 200
-- files beside it, removed with the row. Rows from before stay null, and so
-- does the attempt that committed them. The new columns have no default, so
-- no row is rewritten. Commits would queue behind the statements while they
-- wait on a checkpoint's lock, so the wait ends, and the migration is run
-- again.
CREATE TABLE IF NOT EXISTS "checkpoint_file_changes" (
	"session_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"position" integer NOT NULL,
	"path" text NOT NULL,
	"previous_path" text,
	"additions" integer,
	"deletions" integer,
	"binary" boolean NOT NULL,
	"untracked" boolean NOT NULL,
	CONSTRAINT "checkpoint_file_changes_session_id_revision_position_pk" PRIMARY KEY("session_id","revision","position"),
	CONSTRAINT "checkpoint_file_changes_position_check" CHECK ("checkpoint_file_changes"."position" >= 0 AND "checkpoint_file_changes"."position" < 200),
	CONSTRAINT "checkpoint_file_changes_path_check" CHECK (char_length("checkpoint_file_changes"."path") BETWEEN 1 AND 512 AND ("checkpoint_file_changes"."previous_path" IS NULL OR char_length("checkpoint_file_changes"."previous_path") BETWEEN 1 AND 512)),
	CONSTRAINT "checkpoint_file_changes_counts_check" CHECK (("checkpoint_file_changes"."additions" IS NULL) = ("checkpoint_file_changes"."deletions" IS NULL) AND ("checkpoint_file_changes"."additions" IS NULL OR ("checkpoint_file_changes"."additions" >= 0 AND "checkpoint_file_changes"."deletions" >= 0 AND NOT "checkpoint_file_changes"."binary" AND NOT "checkpoint_file_changes"."untracked")))
);
--> statement-breakpoint
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "checkpoints" ADD COLUMN IF NOT EXISTS "attempt_id" text;--> statement-breakpoint
ALTER TABLE "checkpoints" ADD COLUMN IF NOT EXISTS "changed_files" integer;--> statement-breakpoint
ALTER TABLE "checkpoints" ADD COLUMN IF NOT EXISTS "lines_added" integer;--> statement-breakpoint
ALTER TABLE "checkpoints" ADD COLUMN IF NOT EXISTS "lines_deleted" integer;--> statement-breakpoint
ALTER TABLE "checkpoint_file_changes" DROP CONSTRAINT IF EXISTS "checkpoint_file_changes_checkpoint_fk";--> statement-breakpoint
ALTER TABLE "checkpoint_file_changes" ADD CONSTRAINT "checkpoint_file_changes_checkpoint_fk" FOREIGN KEY ("session_id","revision") REFERENCES "public"."checkpoints"("session_id","revision") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
RESET lock_timeout;
