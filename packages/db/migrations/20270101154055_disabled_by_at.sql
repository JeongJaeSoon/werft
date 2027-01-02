ALTER TABLE "memberships" ADD COLUMN "disabled_by_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "disabled_by_at" timestamp with time zone;