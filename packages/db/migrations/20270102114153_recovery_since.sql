SET LOCAL lock_timeout = '5s';--> statement-breakpoint
-- When a session began to wait on a person's recovery decision, which tells two
-- such waits of one turn apart. Kept by a trigger, so the release before this
-- one writes it too. Null on a session waiting already, told of as before.
ALTER TABLE "sessions" ADD COLUMN "recovery_since" timestamp with time zone;--> statement-breakpoint
CREATE FUNCTION "sessions_track_recovery_since"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."recovery_since" := CASE
    WHEN NEW."admission_state" = 'recovery_required' THEN clock_timestamp()
  END;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "sessions_track_recovery_since" BEFORE UPDATE ON "sessions" FOR EACH ROW WHEN (OLD."admission_state" IS DISTINCT FROM NEW."admission_state") EXECUTE FUNCTION "sessions_track_recovery_since"();
