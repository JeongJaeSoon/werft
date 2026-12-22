-- migrate:no-transaction
-- Replace each check atomically. Validate after releasing the write lock,
-- and allow every statement to run again after a lock timeout.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN IF NOT EXISTS "installed_docker" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN IF NOT EXISTS "docker_requested" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN IF NOT EXISTS "docker" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN IF NOT EXISTS "docker_deviation" text;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN IF NOT EXISTS "docker_policy" text;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN IF NOT EXISTS "repository_configs" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN IF NOT EXISTS "tools" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN IF NOT EXISTS "tool_deviation" text;--> statement-breakpoint
ALTER TABLE "launch_plans" DROP CONSTRAINT IF EXISTS "launch_plans_docker_check", ADD CONSTRAINT "launch_plans_docker_check" CHECK (NOT "launch_plans"."docker" OR ("launch_plans"."runtime" IS NOT DISTINCT FROM 'highest' AND "launch_plans"."docker_requested" AND "launch_plans"."installed_docker" AND "launch_plans"."installed_highest" AND "launch_plans"."docker_policy" IS NOT DISTINCT FROM 'repository')) NOT VALID;--> statement-breakpoint
ALTER TABLE "launch_plans" VALIDATE CONSTRAINT "launch_plans_docker_check";--> statement-breakpoint
ALTER TABLE "launch_plans" DROP CONSTRAINT IF EXISTS "launch_plans_decided_by_check", ADD CONSTRAINT "launch_plans_decided_by_check" CHECK ("launch_plans"."decided_by" IN ('agent_setting', 'installation', 'repository_file')) NOT VALID;--> statement-breakpoint
ALTER TABLE "launch_plans" VALIDATE CONSTRAINT "launch_plans_decided_by_check";--> statement-breakpoint
RESET lock_timeout;
