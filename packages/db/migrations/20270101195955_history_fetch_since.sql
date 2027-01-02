SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN "history_fetch_since" timestamp with time zone;