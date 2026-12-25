ALTER TABLE "slack_install_states" ALTER COLUMN "agent_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "slack_installations" ADD COLUMN "connected_by" uuid;