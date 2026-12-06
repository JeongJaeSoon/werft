-- How many unasked turns of an overheard post a channel had dropped unrun,
-- too late for the post, beside its other tallies. One column with a
-- constant default, so no row is rewritten; an older image names its own
-- columns when it writes a tally and leaves this one at 0. May run again.
ALTER TABLE "judgment_channel_tallies" ADD COLUMN IF NOT EXISTS "stale_count" bigint DEFAULT 0 NOT NULL;
