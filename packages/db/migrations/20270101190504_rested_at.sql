SET LOCAL lock_timeout = '5s';--> statement-breakpoint
-- When a session was left with no worker, the clock its workspace is given
-- back by: updated_at moves with every other change of the row. Kept by a
-- trigger, so the release before this one writes it too. Null on a session
-- at rest already, which goes by updated_at as before.
ALTER TABLE "sessions" ADD COLUMN "rested_at" timestamp with time zone;--> statement-breakpoint
CREATE FUNCTION "sessions_track_rested_at"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."admission_state" IN ('active', 'stopped')
      AND NEW."execution_id" IS NULL AND NEW."pod_id" IS NULL THEN
    NEW."rested_at" := statement_timestamp();
  ELSE
    NEW."rested_at" := NULL;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "sessions_track_rested_at" BEFORE UPDATE ON "sessions" FOR EACH ROW WHEN (OLD."admission_state" IS DISTINCT FROM NEW."admission_state" OR OLD."execution_id" IS DISTINCT FROM NEW."execution_id" OR OLD."pod_id" IS DISTINCT FROM NEW."pod_id") EXECUTE FUNCTION "sessions_track_rested_at"();
