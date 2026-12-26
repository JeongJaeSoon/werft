-- A call charged at an estimate is now corrected when its real usage comes
-- late: its provider_usage row is updated, which nothing did before. The
-- session's token count and its per-model sums follow the row: the insert's
-- function adds the new figures, and the one below takes the old ones back.
-- provider_usage_totals, the platform metrics' counters, keeps the estimate:
-- a counter that went down would read as a restart. An older image updates no
-- row, so the triggers never fire under it. Creating them waits for the usage
-- inserts in flight; the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE FUNCTION "sessions_uncount_provider_tokens"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "sessions"
    SET "provider_tokens" = GREATEST("provider_tokens" - OLD."input_tokens" - OLD."cache_creation_input_tokens" - OLD."cache_read_input_tokens" - OLD."output_tokens", 0)
    WHERE "id" = OLD."session_id";
  UPDATE "session_model_usage"
    SET "input_tokens" = GREATEST("input_tokens" - OLD."input_tokens", 0),
        "output_tokens" = GREATEST("output_tokens" - OLD."output_tokens", 0),
        "cache_read_input_tokens" = GREATEST("cache_read_input_tokens" - OLD."cache_read_input_tokens", 0),
        "cache_creation_input_tokens" = GREATEST("cache_creation_input_tokens" - OLD."cache_creation_input_tokens", 0),
        -- A pair the start pass has not summed yet stays null.
        "cache_creation_1h_input_tokens" = CASE WHEN "cache_creation_1h_input_tokens" IS NOT NULL
          THEN GREATEST("cache_creation_1h_input_tokens" - OLD."cache_creation_1h_input_tokens", 0) END,
        "cost_usd" = GREATEST("cost_usd" - OLD."cost_usd", 0)
    WHERE "session_id" = OLD."session_id" AND "model" = OLD."model";
  -- The model that answered may not be the one the estimate named.
  DELETE FROM "session_model_usage" AS "pair"
    WHERE "pair"."session_id" = OLD."session_id" AND "pair"."model" = OLD."model"
      AND NOT EXISTS (
        SELECT 1 FROM "provider_usage" AS "u"
        WHERE "u"."session_id" = OLD."session_id" AND "u"."model" = OLD."model");
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER "provider_usage_correct_count" AFTER UPDATE ON "provider_usage"
  FOR EACH ROW EXECUTE FUNCTION "sessions_count_provider_tokens"();--> statement-breakpoint
CREATE TRIGGER "provider_usage_correct_uncount" AFTER UPDATE ON "provider_usage"
  FOR EACH ROW EXECUTE FUNCTION "sessions_uncount_provider_tokens"();--> statement-breakpoint
RESET lock_timeout;
