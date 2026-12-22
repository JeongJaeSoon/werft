-- migrate:no-transaction
-- A launch plan records the installation's lowest level too, so a plan made
-- before an operator raised it is no longer taken. The default is a constant,
-- so no row is rewritten, and every plan made so far was made under `reduced`.
-- The check is added unvalidated and validated after, so the table is not
-- locked while it is read. A wait on another session's lock ends, and the
-- migration is run again: every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN IF NOT EXISTS "installed_lowest" text DEFAULT 'reduced' NOT NULL;--> statement-breakpoint
ALTER TABLE "launch_plans" DROP CONSTRAINT IF EXISTS "launch_plans_installed_lowest_check", ADD CONSTRAINT "launch_plans_installed_lowest_check" CHECK ("launch_plans"."installed_lowest" IN ('reduced', 'standard', 'highest')) NOT VALID;--> statement-breakpoint
ALTER TABLE "launch_plans" VALIDATE CONSTRAINT "launch_plans_installed_lowest_check";--> statement-breakpoint
RESET lock_timeout;
