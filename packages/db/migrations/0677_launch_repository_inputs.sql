ALTER TABLE "launch_plans" DROP CONSTRAINT "launch_plans_decided_by_check";--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN "installed_docker" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN "docker_requested" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN "docker" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN "docker_deviation" text;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN "docker_policy" text;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN "repository_configs" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN "tools" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN "tool_deviation" text;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD CONSTRAINT "launch_plans_docker_check" CHECK (NOT "launch_plans"."docker" OR ("launch_plans"."runtime" IS NOT DISTINCT FROM 'highest' AND "launch_plans"."docker_requested" AND "launch_plans"."installed_docker" AND "launch_plans"."installed_highest" AND "launch_plans"."docker_policy" IS NOT DISTINCT FROM 'repository'));--> statement-breakpoint
ALTER TABLE "launch_plans" ADD CONSTRAINT "launch_plans_decided_by_check" CHECK ("launch_plans"."decided_by" IN ('agent_setting', 'installation', 'repository_file'));