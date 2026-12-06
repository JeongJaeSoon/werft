-- How many overheard posts a channel had dropped unjudged, their batch past
-- its time while it waited for a judgment, beside its other tallies. One
-- column with a constant default, so no row is rewritten; an older image
-- names its own columns when it writes a tally and leaves this one at 0. May
-- run again.
ALTER TABLE "judgment_channel_tallies" ADD COLUMN IF NOT EXISTS "crowded_count" bigint DEFAULT 0 NOT NULL;
