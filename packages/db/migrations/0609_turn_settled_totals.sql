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
-- functions and the table, put storage_usage_charge_turn back as 0379 defines
-- it, and delete this migration's row from __drizzle_migrations so it can run
-- again.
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
CREATE OR REPLACE FUNCTION "turn_settled_totals_count"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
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
-- The storage charge (0379) locks the installation's storage_usage row at
-- commit; the settle count above holds the advisory lock there too. A
-- transaction that takes them in the other order from another would wait for
-- each other forever, so the charge takes the same advisory lock first and
-- both orders lock in one order. The body is 0379's, apart from that lock.
CREATE OR REPLACE FUNCTION "storage_usage_charge_turn"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  kept bigint;
  -- Empty, not null, on a connection whose earlier transaction set it.
  cap text := current_setting('werft.storage_limit_bytes', true);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('turn_settled_totals', 0));
  UPDATE "storage_usage"
    SET "bytes" = "bytes" + octet_length(NEW."message"), "updated_at" = now()
    WHERE "scope" = 'installation'
    RETURNING "bytes" INTO kept;
  IF NOT FOUND THEN
    -- No row yet, on a database the 0107 backfill did not seed.
    INSERT INTO "storage_usage" ("scope", "bytes")
    VALUES ('installation', octet_length(NEW."message"))
    ON CONFLICT ("scope") DO UPDATE
      SET "bytes" = "storage_usage"."bytes" + EXCLUDED."bytes", "updated_at" = now()
    RETURNING "bytes" INTO kept;
  END IF;
  IF cap <> '' AND kept > cap::bigint THEN
    RAISE EXCEPTION 'storage limit exceeded: % bytes kept, limit %', kept, cap
      USING ERRCODE = 'WF001';
  END IF;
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
