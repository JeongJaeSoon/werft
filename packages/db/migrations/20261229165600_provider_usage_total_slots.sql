-- Every usage report adds to this table, so the wait for the ones under way
-- ends and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "provider_usage_totals" ADD COLUMN "slot" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "provider_usage_totals" DROP CONSTRAINT "provider_usage_totals_model_priced_by_pk";--> statement-breakpoint
ALTER TABLE "provider_usage_totals" ADD CONSTRAINT "provider_usage_totals_model_priced_by_slot_pk" PRIMARY KEY("model","priced_by","slot");--> statement-breakpoint
-- A connection adds to its own slot of the pair: two reports of one model
-- wait for each other's commit only when their connections share one. The
-- row every report took before was also what a recount waited on. The shared
-- lock is that now, since a slot's first row is not there to be locked.
CREATE OR REPLACE FUNCTION "provider_usage_totals_add"() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtext('provider_usage_totals'), "r"."pair")
  FROM (SELECT DISTINCT hashtext("model" || ' ' || "priced_by") AS "pair" FROM "added_rows" ORDER BY 1) AS "r";
  INSERT INTO "provider_usage_totals" AS "t" ("model", "priced_by", "slot", "calls", "input_tokens", "output_tokens",
    "cache_read_input_tokens", "cache_creation_input_tokens", "cost_usd", "first_at")
  SELECT "model", "priced_by", (pg_backend_pid() % 16)::smallint, count(*), sum("input_tokens"), sum("output_tokens"),
         sum("cache_read_input_tokens"), sum("cache_creation_input_tokens"), sum("cost_usd"), min("recorded_at")
  FROM "added_rows" GROUP BY "model", "priced_by"
  ON CONFLICT ("model", "priced_by", "slot") DO UPDATE
    SET "calls" = "t"."calls" + EXCLUDED."calls",
        "input_tokens" = "t"."input_tokens" + EXCLUDED."input_tokens",
        "output_tokens" = "t"."output_tokens" + EXCLUDED."output_tokens",
        "cache_read_input_tokens" = "t"."cache_read_input_tokens" + EXCLUDED."cache_read_input_tokens",
        "cache_creation_input_tokens" = "t"."cache_creation_input_tokens" + EXCLUDED."cache_creation_input_tokens",
        "cost_usd" = "t"."cost_usd" + EXCLUDED."cost_usd",
        "first_at" = LEAST("t"."first_at", EXCLUDED."first_at");
  RETURN NULL;
END
$$;--> statement-breakpoint
-- As before, after every report under way: without the lock, one that commits
-- its slot's first row between the two statements below is counted twice.
CREATE OR REPLACE FUNCTION "provider_usage_totals_recount"() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('provider_usage_totals'), "r"."pair")
  FROM (SELECT DISTINCT hashtext("model" || ' ' || "priced_by") AS "pair" FROM "removed_rows" ORDER BY 1) AS "r";
  DELETE FROM "provider_usage_totals" AS "t"
  USING (SELECT DISTINCT "model", "priced_by" FROM "removed_rows") AS "r"
  WHERE "t"."model" = "r"."model" AND "t"."priced_by" = "r"."priced_by";
  INSERT INTO "provider_usage_totals" ("model", "priced_by", "calls", "input_tokens", "output_tokens",
    "cache_read_input_tokens", "cache_creation_input_tokens", "cost_usd", "first_at")
  SELECT "u"."model", "u"."priced_by", count(*), sum("u"."input_tokens"), sum("u"."output_tokens"),
         sum("u"."cache_read_input_tokens"), sum("u"."cache_creation_input_tokens"), sum("u"."cost_usd"),
         min("u"."recorded_at")
  FROM "provider_usage" "u"
  JOIN (SELECT DISTINCT "model", "priced_by" FROM "removed_rows") AS "r"
    ON "r"."model" = "u"."model" AND "r"."priced_by" = "u"."priced_by"
  GROUP BY "u"."model", "u"."priced_by";
  RETURN NULL;
END
$$;
