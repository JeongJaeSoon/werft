-- Which of its places a look-around run read, as the server judged it once the
-- run was over. Nullable with no default, so no row is rewritten; a run from
-- before it, or one an older release ends, was not judged.
ALTER TABLE "routine_runs" ADD COLUMN "place_reads" jsonb;
