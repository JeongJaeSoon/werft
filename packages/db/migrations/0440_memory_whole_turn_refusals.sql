-- migrate:no-transaction
-- A turn's harvest refused whole is recorded beside the files refused one by
-- one, with the turn's refusal as its reason, so the reason check takes those
-- too. The table grows with use: the wider check is added NOT VALID and
-- validated in a statement of its own. Neither waits long on another
-- session's lock, behind which every writer of the table would queue: the
-- wait ends, and the migration is run again. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "memory_harvest_refusals" DROP CONSTRAINT IF EXISTS "memory_harvest_refusals_reason_check", ADD CONSTRAINT "memory_harvest_refusals_reason_check" CHECK ("memory_harvest_refusals"."reason" IN ('path', 'size', 'file_count', 'folder_size', 'secret', 'variable_value', 'sources_overflow', 'source_deleted', 'check_failed', 'no_turn', 'other_agent', 'memory_off', 'memory_not_mounted', 'turn_not_read_write')) NOT VALID;--> statement-breakpoint
ALTER TABLE "memory_harvest_refusals" VALIDATE CONSTRAINT "memory_harvest_refusals_reason_check";--> statement-breakpoint
RESET lock_timeout;
