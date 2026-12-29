-- Five tables no release ever wrote a row to. The last code that read any of
-- them is v0.6.7's.
-- contract: memory_candidate_releases last used by v0.6.7
-- contract: memory_candidates last used by v0.6.7
-- contract: memory_derivations last used by v0.6.7
-- contract: memory_promotions last used by v0.6.7
-- contract: memory_tombstones last used by v0.6.7
--
-- Should one hold a row all the same, somebody put it there by hand: all five
-- stay, and nothing else depends on them. The drop also locks
-- "memory_documents", "memory_revisions" and "users", and their writers would
-- queue behind it, so the wait ends and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "memory_candidate_releases")
    OR EXISTS (SELECT 1 FROM "memory_candidates")
    OR EXISTS (SELECT 1 FROM "memory_derivations")
    OR EXISTS (SELECT 1 FROM "memory_promotions")
    OR EXISTS (SELECT 1 FROM "memory_tombstones")
  THEN
    RAISE NOTICE 'The unused memory tables hold rows and were left as they are';
    RETURN;
  END IF;
  DROP TABLE "memory_candidate_releases";
  DROP TABLE "memory_candidates";
  DROP TABLE "memory_derivations";
  DROP TABLE "memory_promotions";
  DROP TABLE "memory_tombstones";
END $$;--> statement-breakpoint
RESET lock_timeout;
