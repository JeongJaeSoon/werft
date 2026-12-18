-- Settled turns summed as they settle, so a metrics scrape reads this small
-- table instead of every turn. A row holds the turns of one status whose
-- duration, rounded up to whole seconds, is `upto` (-1: not timed; 3601:
-- longer than an hour), so a histogram bound of whole seconds up to 3600
-- reads exactly what a count over `turns` would. Seconds stay numeric, so
-- the sums add up to the very sum over `turns` (greatest() passes over a
-- null, so a turn not timed adds 0).
--
-- Each change is counted at commit, as the turns' Slack status is: the
-- totals row is the transaction's last lock, and a rolled-back write counts
-- nothing. A turn changed twice in one transaction is counted at each
-- change, and the changes add up.
--
-- The backfill reads every turn under a lock that holds turn writes back
-- until the migration commits (1.3 to 1.6 s at 1.5 million turns on PGlite); a
-- lock it cannot take within the timeout fails the migration, which then
-- runs again. The previous release writes turns as it did and the triggers
-- count them. To go back for good: drop the four triggers, the three
-- functions and the table. The migrator runs only what is newer than the
-- newest row in __drizzle_migrations, so deleting this migration's row runs
-- it again only while no later migration has been applied.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "turn_settled_totals" (
	"status" text NOT NULL,
	"upto" integer NOT NULL,
	"turns" bigint NOT NULL,
	"seconds" numeric NOT NULL,
	CONSTRAINT "turn_settled_totals_status_upto_pk" PRIMARY KEY("status","upto"),
	CONSTRAINT "turn_settled_totals_upto_check" CHECK ("turn_settled_totals"."upto" BETWEEN -1 AND 3601)
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "turn_settled_upto"("started_at" timestamp with time zone, "ended_at" timestamp with time zone) RETURNS integer
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN "started_at" IS NULL OR "ended_at" IS NULL THEN -1
    ELSE least(ceil(greatest(extract(epoch FROM "ended_at" - "started_at"), 0)), 3601)::integer END
$$;
--> statement-breakpoint
-- A transaction settling turns in several rows fires once per turn, in no
-- set order across rows; one lock taken first keeps two such transactions
-- from each holding a row the other waits on. It is held from the first
-- firing at commit to the commit's end.
--
-- The installation's storage_usage row comes before that lock: the storage
-- charge (0379) locks the row at the commit of every turn insert, and an API
-- build from before 0379 holds it FOR UPDATE while it writes turns. Taking
-- the row first keeps every writer of turns in one order (row, then the
-- advisory lock, then totals rows). A database without the row gets it here,
-- as the charge would add it, so there is always a row to wait on.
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
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "turn_settled_totals_clear"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "turn_settled_totals";
  RETURN NULL;
END
$$;
--> statement-breakpoint
LOCK TABLE "turns" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
DROP TRIGGER IF EXISTS "turns_settled_count_insert" ON "turns";--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "turns_settled_count_insert" AFTER INSERT ON "turns"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW."status" IN ('completed', 'failed', 'interrupted', 'cancelled'))
  EXECUTE FUNCTION "turn_settled_totals_count"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "turns_settled_count_update" ON "turns";--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "turns_settled_count_update" AFTER UPDATE ON "turns"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN ((OLD."status" IN ('completed', 'failed', 'interrupted', 'cancelled')
      OR NEW."status" IN ('completed', 'failed', 'interrupted', 'cancelled'))
    AND (OLD."status", OLD."started_at", OLD."ended_at")
      IS DISTINCT FROM (NEW."status", NEW."started_at", NEW."ended_at"))
  EXECUTE FUNCTION "turn_settled_totals_count"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "turns_settled_count_delete" ON "turns";--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "turns_settled_count_delete" AFTER DELETE ON "turns"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD."status" IN ('completed', 'failed', 'interrupted', 'cancelled'))
  EXECUTE FUNCTION "turn_settled_totals_count"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "turns_settled_count_truncate" ON "turns";--> statement-breakpoint
CREATE TRIGGER "turns_settled_count_truncate" AFTER TRUNCATE ON "turns"
  FOR EACH STATEMENT EXECUTE FUNCTION "turn_settled_totals_clear"();--> statement-breakpoint
INSERT INTO "turn_settled_totals" ("status", "upto", "turns", "seconds")
SELECT "status", "turn_settled_upto"("started_at", "ended_at"), count(*),
  coalesce(sum(greatest(extract(epoch FROM "ended_at" - "started_at"), 0)), 0)
FROM "turns"
WHERE "status" IN ('completed', 'failed', 'interrupted', 'cancelled')
GROUP BY 1, 2;--> statement-breakpoint
RESET lock_timeout;
