ALTER TABLE "approval_checkpoints" ADD COLUMN "remote_base_attached" boolean;--> statement-breakpoint
ALTER TABLE "checkpoints" ADD COLUMN "remote_base_attached" boolean;