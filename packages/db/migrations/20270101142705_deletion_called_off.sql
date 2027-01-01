SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "hidden_conversations" ADD COLUMN "deletion_hid" boolean;--> statement-breakpoint
ALTER TABLE "hidden_sessions" ADD COLUMN "by_deletion" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "deletions_released" integer;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "deletions_released_at" timestamp with time zone;--> statement-breakpoint
-- What a booking hid goes with it, also where the release before calls it off.
CREATE FUNCTION "hidden_conversations_end_booking"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW."deletion_hid" := NULL;
  UPDATE "hidden_sessions" SET "by_deletion" = false
  WHERE "hidden_id" = NEW."id" AND "by_deletion";
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "hidden_conversations_end_booking" BEFORE UPDATE OF "state" ON "hidden_conversations"
FOR EACH ROW WHEN (OLD."state" = 'delete_scheduled' AND NEW."state" = 'hidden')
EXECUTE FUNCTION "hidden_conversations_end_booking"();
