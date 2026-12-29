ALTER TABLE "approval_checkpoints" ADD COLUMN "remote_base_attached" text[];--> statement-breakpoint
ALTER TABLE "checkpoints" ADD COLUMN "remote_base_attached" text[];
