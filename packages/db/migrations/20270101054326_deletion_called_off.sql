SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "hidden_conversations" ADD COLUMN "deletion_hid" boolean;--> statement-breakpoint
ALTER TABLE "hidden_sessions" ADD COLUMN "by_deletion" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "deletions_released" integer;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "deletions_released_at" timestamp with time zone;
