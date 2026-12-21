-- migrate:no-transaction
-- The runtime a worker launch runs in, kept on the launch so every later
-- build and adopt of it asks for the same one. The column is nullable with no
-- default, so no row is rewritten: a launch reserved before it was kept stays
-- null and is read as the standard runtime. The CHECK is added NOT VALID in
-- one statement with the drop of any earlier one, so no write lands between,
-- then validated in a statement of its own, so no scan holds a write lock.
-- The writers of the table would queue behind each ALTER while it waits on
-- another session's lock, so the wait ends, and the migration is run again:
-- every statement may run again. An image before this one writes no runtime.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "worker_launches" ADD COLUMN IF NOT EXISTS "runtime" text;--> statement-breakpoint
ALTER TABLE "worker_launches" DROP CONSTRAINT IF EXISTS "worker_launches_runtime_check", ADD CONSTRAINT "worker_launches_runtime_check" CHECK ("worker_launches"."runtime" IS NULL OR "worker_launches"."runtime" IN ('default', 'standard', 'highest')) NOT VALID;--> statement-breakpoint
ALTER TABLE "worker_launches" VALIDATE CONSTRAINT "worker_launches_runtime_check";--> statement-breakpoint
RESET lock_timeout;
