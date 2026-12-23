-- migrate:no-transaction
-- The records of deletions that did not wait for the object store, until it
-- has them, and a delete of a conversation's records carried out again from
-- its record, which names no person: records_deleted_by_user_id may be null
-- while records_deleted_at is not. The new check is looser than the one
-- before, so every row passes it, and a control host from before writes as it
-- did. The constraint goes in NOT VALID in the statement that drops the old
-- one, so no write lands between, and is validated in a statement of its own,
-- so the scan holds no lock that stops reads or writes. The table's writers
-- would queue behind the ALTER while it waits on another session's lock, so
-- the wait ends, and the migration is run again. Every statement may run
-- again.
CREATE TABLE IF NOT EXISTS "pending_deletion_records" (
	"record_id" text PRIMARY KEY NOT NULL,
	"body" text NOT NULL,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversations" DROP CONSTRAINT IF EXISTS "conversations_records_deleted_check", ADD CONSTRAINT "conversations_records_deleted_check" CHECK ("conversations"."records_deleted_by_user_id" IS NULL OR "conversations"."records_deleted_at" IS NOT NULL) NOT VALID;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
ALTER TABLE "conversations" VALIDATE CONSTRAINT "conversations_records_deleted_check";
