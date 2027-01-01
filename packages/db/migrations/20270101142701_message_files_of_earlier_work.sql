SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "message_files" ADD COLUMN "from_key" text;--> statement-breakpoint
ALTER TABLE "message_files" ADD COLUMN "from_version" text;--> statement-breakpoint
ALTER TABLE "message_files" ADD COLUMN "from_session_ids" uuid[];
