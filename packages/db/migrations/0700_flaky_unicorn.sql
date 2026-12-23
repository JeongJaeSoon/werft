ALTER TABLE "approval_checkpoints" ADD COLUMN "remote_base_commit" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "restore_success_count" integer DEFAULT 0 NOT NULL;