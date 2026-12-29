ALTER TABLE "agent_waits" ADD COLUMN "follows_reviews" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_account_asks" ADD COLUMN "answered_rest" boolean DEFAULT true NOT NULL;