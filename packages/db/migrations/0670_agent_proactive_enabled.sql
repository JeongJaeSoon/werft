-- Whether an agent speaks first in channels. Every agent starts with it on,
-- so nothing changes until a person turns one off. The default is a
-- constant, so the column touches only the catalog and no row is rewritten.
--
-- Every request reads agents, and those would queue behind the ALTER while it
-- waits, so the wait ends and the migration is run again. The previous
-- release reads no such column and runs on the migrated database. To go back
-- for good: drop the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "proactive_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
RESET lock_timeout;
