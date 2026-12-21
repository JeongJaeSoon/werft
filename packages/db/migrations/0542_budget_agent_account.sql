-- migrate:no-transaction
-- The ledger knows an agent's account and limit: 'agent' joins the owner
-- kinds of budget_accounts and the subjects of budget_limits. No row
-- changes. Each CHECK is dropped and added again NOT VALID in one
-- statement, so no write lands between, then validated in a statement of
-- its own, so no scan holds a write lock. Every statement may run again.
-- Nothing writes the new kind yet; an older image never does, and reads
-- only the kinds it asks for by name.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "budget_accounts" DROP CONSTRAINT IF EXISTS "budget_accounts_owner_kind_check", ADD CONSTRAINT "budget_accounts_owner_kind_check" CHECK ("budget_accounts"."owner_kind" IN ('user','team','agent')) NOT VALID;--> statement-breakpoint
ALTER TABLE "budget_accounts" VALIDATE CONSTRAINT "budget_accounts_owner_kind_check";--> statement-breakpoint
ALTER TABLE "budget_limits" DROP CONSTRAINT IF EXISTS "budget_limits_subject_check", ADD CONSTRAINT "budget_limits_subject_check" CHECK ("budget_limits"."subject" IN ('person_default','user','team','agent')) NOT VALID;--> statement-breakpoint
ALTER TABLE "budget_limits" VALIDATE CONSTRAINT "budget_limits_subject_check";--> statement-breakpoint
RESET lock_timeout;
