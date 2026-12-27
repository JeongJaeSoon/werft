-- A failed turn keeps the error table's code beside its reason, and the failed
-- turns are summed by it, so a metrics scrape reads a row per code. A turn
-- that failed before this, or under an older image, has none and is summed as
-- `none`: the codes add up to the `failed` rows of turn_settled_totals.
--
-- The function that keeps those rows keeps these too, after the locks it
-- already takes and in one transaction with them. Its triggers stay as they
-- are: a code is only ever written together with the status. The column has no
-- default, so no turn is rewritten; adding it waits for the turn writes in
-- flight, and holds new ones back until the migration commits, which the sums
-- below, read from the totals and not from the turns, keep short.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "turn_failed_totals" (
	"error_code" text PRIMARY KEY NOT NULL,
	"turns" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "error_code" text;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "turn_settled_totals_count"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "storage_usage" ("scope", "bytes") VALUES ('installation', 0)
    ON CONFLICT ("scope") DO NOTHING;
  PERFORM 1 FROM "storage_usage" WHERE "scope" = 'installation' FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('turn_settled_totals', 0));
  INSERT INTO "turn_settled_totals" AS "t" ("status", "upto", "turns", "seconds")
  SELECT "d"."status", "turn_settled_upto"("d"."started_at", "d"."ended_at"), sum("d"."n"),
    sum("d"."n" * greatest(extract(epoch FROM "d"."ended_at" - "d"."started_at"), 0))
  FROM (VALUES (OLD."status", OLD."started_at", OLD."ended_at", -1),
               (NEW."status", NEW."started_at", NEW."ended_at", 1))
    AS "d" ("status", "started_at", "ended_at", "n")
  WHERE "d"."status" IN ('completed', 'failed', 'interrupted', 'cancelled')
  GROUP BY 1, 2
  ORDER BY 1, 2
  ON CONFLICT ("status", "upto") DO UPDATE
    SET "turns" = "t"."turns" + EXCLUDED."turns", "seconds" = "t"."seconds" + EXCLUDED."seconds";
  INSERT INTO "turn_failed_totals" AS "f" ("error_code", "turns")
  SELECT coalesce("d"."error_code", 'none'), sum("d"."n")
  FROM (VALUES (OLD."status", OLD."error_code", -1),
               (NEW."status", NEW."error_code", 1))
    AS "d" ("status", "error_code", "n")
  WHERE "d"."status" = 'failed'
  GROUP BY 1
  ORDER BY 1
  ON CONFLICT ("error_code") DO UPDATE
    SET "turns" = "f"."turns" + EXCLUDED."turns";
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "turn_settled_totals_clear"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "turn_settled_totals";
  DELETE FROM "turn_failed_totals";
  RETURN NULL;
END
$$;
--> statement-breakpoint
INSERT INTO "turn_failed_totals" ("error_code", "turns")
SELECT 'none', sum("turns") FROM "turn_settled_totals"
WHERE "status" = 'failed'
HAVING sum("turns") > 0;--> statement-breakpoint
RESET lock_timeout;
