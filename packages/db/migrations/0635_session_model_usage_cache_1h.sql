-- The 1-hour part of each session and model's cache writes, so the usage
-- breakdown can split them from the 5-minute ones. No row is rewritten: the
-- column has no default, a pair from before reads null, and the API's start
-- pass sums its calls into it (session_model_usage only grows, so no UPDATE
-- here). Every provider_usage insert updates its pair and would queue behind
-- the ALTER while it waits on another lock, so the wait ends, and the
-- migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "session_model_usage" ADD COLUMN IF NOT EXISTS "cache_creation_1h_input_tokens" bigint;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
-- As before, plus the 1-hour writes. A pair still null stays null (LEAST
-- would skip the null and give the cap) until the start pass, which locks
-- the pair before it sums, fills it; a call it could not see adds to the sum
-- after it.
CREATE OR REPLACE FUNCTION "sessions_count_provider_tokens"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH "counted" AS (
    UPDATE "sessions"
      SET "provider_tokens" = LEAST(
        "provider_tokens"::numeric + NEW."input_tokens" + NEW."cache_creation_input_tokens" + NEW."cache_read_input_tokens" + NEW."output_tokens",
        9007199254740991
      )::bigint
      WHERE "id" = NEW."session_id"
      RETURNING "created_at", "agent_release_id"
  )
  INSERT INTO "session_model_usage" AS "pair" ("session_id", "model", "session_created_at", "agent_id",
    "input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens",
    "cache_creation_1h_input_tokens", "cost_usd")
  SELECT NEW."session_id", NEW."model", "counted"."created_at",
         (SELECT "agent_id" FROM "agent_releases" WHERE "id" = "counted"."agent_release_id"),
         LEAST(NEW."input_tokens", 9007199254740991), LEAST(NEW."output_tokens", 9007199254740991),
         LEAST(NEW."cache_read_input_tokens", 9007199254740991),
         LEAST(NEW."cache_creation_input_tokens", 9007199254740991),
         LEAST(NEW."cache_creation_1h_input_tokens", 9007199254740991), NEW."cost_usd"
  FROM "counted"
  ON CONFLICT ("session_id", "model") DO UPDATE
    SET "input_tokens" = LEAST("pair"."input_tokens"::numeric + EXCLUDED."input_tokens", 9007199254740991)::bigint,
        "output_tokens" = LEAST("pair"."output_tokens"::numeric + EXCLUDED."output_tokens", 9007199254740991)::bigint,
        "cache_read_input_tokens" = LEAST("pair"."cache_read_input_tokens"::numeric + EXCLUDED."cache_read_input_tokens", 9007199254740991)::bigint,
        "cache_creation_input_tokens" = LEAST("pair"."cache_creation_input_tokens"::numeric + EXCLUDED."cache_creation_input_tokens", 9007199254740991)::bigint,
        "cache_creation_1h_input_tokens" = CASE WHEN "pair"."cache_creation_1h_input_tokens" IS NOT NULL
          THEN LEAST("pair"."cache_creation_1h_input_tokens"::numeric + EXCLUDED."cache_creation_1h_input_tokens", 9007199254740991)::bigint END,
        "cost_usd" = LEAST("pair"."cost_usd" + EXCLUDED."cost_usd", 99999999.999999);
  RETURN NULL;
END
$$;
