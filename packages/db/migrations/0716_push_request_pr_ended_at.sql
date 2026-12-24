SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "push_requests" ADD COLUMN "pr_ended_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
