-- migrate:no-transaction
-- The fence an agent's workers run inside. A column with a constant default
-- rewrites no row: every agent that was there reads as standard, and so does
-- every agent made after. The CHECK is added NOT VALID in one statement with
-- the drop of any earlier one, so no write lands between, then validated in a
-- statement of its own, so no scan holds a write lock. Writers of the table
-- would queue behind each ALTER while it waits on another session's lock, so
-- the wait ends, and the migration is run again: every statement may run
-- again. An image before this one never writes the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "security_level" text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" DROP CONSTRAINT IF EXISTS "agents_security_level_check", ADD CONSTRAINT "agents_security_level_check" CHECK ("agents"."security_level" IN ('reduced', 'standard', 'highest')) NOT VALID;--> statement-breakpoint
ALTER TABLE "agents" VALIDATE CONSTRAINT "agents_security_level_check";--> statement-breakpoint
RESET lock_timeout;
