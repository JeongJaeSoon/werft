SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "session_share_targets" ADD COLUMN "view_only" boolean DEFAULT false NOT NULL;