-- migrate:no-transaction
-- How a size refusal came: the body handed in was over a memory file's limit
-- (handed_in), the body merged with another session's was (merged), or the
-- body was held apart as a revision (held_apart). Nullable with no default:
-- no row is rewritten, every row from before stays null, and a control host
-- from before the column records refusals without it. The CHECK goes in NOT
-- VALID, then is validated in a statement of its own, outside a transaction,
-- so the scan holds no lock that stops reads or writes; every row before
-- passes it. The table's writers would queue behind the ALTER while it waits
-- on another session's lock, so the wait ends, and the migration is run
-- again. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "memory_harvest_refusals" ADD COLUMN IF NOT EXISTS "cause" text;--> statement-breakpoint
ALTER TABLE "memory_harvest_refusals" DROP CONSTRAINT IF EXISTS "memory_harvest_refusals_cause_check", ADD CONSTRAINT "memory_harvest_refusals_cause_check" CHECK ("memory_harvest_refusals"."cause" IS NULL OR ("memory_harvest_refusals"."reason" = 'size' AND "memory_harvest_refusals"."cause" IN ('handed_in', 'merged', 'held_apart'))) NOT VALID;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
ALTER TABLE "memory_harvest_refusals" VALIDATE CONSTRAINT "memory_harvest_refusals_cause_check";
