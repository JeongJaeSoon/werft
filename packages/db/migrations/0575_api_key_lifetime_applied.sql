-- When an admin applied a kind's maximum lifetime to a key that had no
-- expiry, and gave it one 30 days out. NULL on every key until then; no row
-- is written here, so no key's expiry changes with this migration.
--
-- Every request with a key reads api_keys and its use is touched, and those
-- would queue behind the ALTER while it waits, so the wait ends and the
-- migration is run again. The previous release reads no new column and runs
-- on the migrated database. To go back for good: drop the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "lifetime_applied_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
