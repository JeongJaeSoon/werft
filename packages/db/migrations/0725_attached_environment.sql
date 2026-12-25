SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN "sets_attached_environment" boolean DEFAULT false NOT NULL;--> statement-breakpoint
RESET lock_timeout;