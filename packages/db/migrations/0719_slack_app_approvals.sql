ALTER TABLE "slack_apps" ADD COLUMN "approval_started_by" uuid;--> statement-breakpoint
ALTER TABLE "slack_apps" ADD COLUMN "approval_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slack_apps" ADD COLUMN "approved_by" uuid;--> statement-breakpoint
ALTER TABLE "slack_apps" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slack_install_states" ADD COLUMN "return_to" text;--> statement-breakpoint
ALTER TABLE "slack_install_states" ADD CONSTRAINT "slack_install_states_return_to_check" CHECK ("slack_install_states"."return_to" IS NULL OR "slack_install_states"."return_to" IN ('approvals','agent'));