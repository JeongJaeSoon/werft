SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "message_files" ADD COLUMN "from_key" text;--> statement-breakpoint
ALTER TABLE "message_files" ADD COLUMN "from_version" text;--> statement-breakpoint
ALTER TABLE "message_files" ADD COLUMN "from_session_ids" uuid[];--> statement-breakpoint
CREATE INDEX "message_files_from_idx" ON "message_files" USING gin ("from_session_ids") WHERE "message_files"."from_session_ids" IS NOT NULL;
