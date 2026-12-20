-- A new agent's shadow day: it waits at off for the first channel a person
-- invites it to, listens in shadow for a day from when that channel can be
-- heard (a private channel's approval, not its invite), then the Slack pass
-- turns it on. The agents already here are written false and keep
-- the switch their people set; only an agent created after this waits. Both
-- defaults are constants, so the columns touch only the catalog and no row
-- is rewritten.
--
-- Every request reads agents, and those would queue behind the ALTER while it
-- waits, so the wait ends and the migration is run again. The previous
-- release reads neither column and runs on the migrated database, but an
-- agent it creates waits for its invite. To go back for good: drop both
-- columns.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "conversation_shadow_awaits_invite" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ALTER COLUMN "conversation_shadow_awaits_invite" SET DEFAULT true;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "conversation_shadow_since" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
