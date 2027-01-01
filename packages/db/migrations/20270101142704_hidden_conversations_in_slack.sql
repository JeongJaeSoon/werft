SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "hidden_conversations" ADD COLUMN "in_slack" boolean;
