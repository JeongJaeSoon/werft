-- How many overheard posts a channel had removed unread because the agent
-- stopped listening to it, beside its other tallies. One column with a
-- constant default, so no row is rewritten; an older image names its own
-- columns when it writes a tally and leaves this one at 0. The tallies'
-- writers would queue behind the ALTER while it waits on another session's
-- lock, so the wait ends and the migration is run again. May run again.
SET LOCAL lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "judgment_channel_tallies" ADD COLUMN IF NOT EXISTS "unlistened_count" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "judgment_channel_tallies" DROP CONSTRAINT IF EXISTS "judgment_channel_tallies_unlistened_check";--> statement-breakpoint
ALTER TABLE "judgment_channel_tallies" ADD CONSTRAINT "judgment_channel_tallies_unlistened_check" CHECK ("judgment_channel_tallies"."unlistened_count" >= 0);
