-- migrate:no-transaction
-- The deletion records in the object store that this database has carried
-- out, and an erasure carried out again from its record, which names no
-- person: erased_by may be null while erased_at is not. The new check is
-- looser than the one before, so every row passes it, and a control host
-- from before writes erasures as it did. The constraint goes in NOT VALID in
-- the statement that drops the old one, so no write lands between, and is
-- validated in a statement of its own, so the scan holds no lock that stops
-- reads or writes. The table's writers would queue behind the ALTER while it
-- waits on another session's lock, so the wait ends, and the migration is
-- run again. Every statement may run again.
CREATE TABLE IF NOT EXISTS "applied_deletion_records" (
	"record_id" text PRIMARY KEY NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "memory_revisions" DROP CONSTRAINT IF EXISTS "memory_revisions_erased_check", ADD CONSTRAINT "memory_revisions_erased_check" CHECK (("memory_revisions"."erased_by" IS NULL OR "memory_revisions"."erased_at" IS NOT NULL) AND ("memory_revisions"."erased_at" IS NULL OR ("memory_revisions"."body" = '' AND "memory_revisions"."unmerged" IS NULL))) NOT VALID;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
ALTER TABLE "memory_revisions" VALIDATE CONSTRAINT "memory_revisions_erased_check";
