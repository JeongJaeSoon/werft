SET LOCAL lock_timeout = '5s';--> statement-breakpoint
-- A row may be of one session alone, and not of a conversation: one nobody
-- used for long, which Werft books the deletion of. It names no place, so the
-- release before this one, which reads a row's place, finds nothing of a
-- conversation to hide or delete by it; and no time, which stands on the
-- session's own row in session_cleanups, as that release reads it.
ALTER TABLE "hidden_conversations" ADD COLUMN "only_session_id" uuid;--> statement-breakpoint
-- When its deletion was gone over to its end. The daily purge goes once over a
-- deleted one that has none.
ALTER TABLE "hidden_conversations" ADD COLUMN "cleared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "session_cleanups" ADD COLUMN "cleared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "hidden_conversations" DROP CONSTRAINT "hidden_conversations_names_check";--> statement-breakpoint
ALTER TABLE "hidden_conversations" ADD CONSTRAINT "hidden_conversations_names_check" CHECK (CASE WHEN "hidden_conversations"."only_session_id" IS NULL
          THEN num_nonnulls("hidden_conversations"."session_id", "hidden_conversations"."topic_id") > 0
            AND num_nonnulls("hidden_conversations"."slack_team_id", "hidden_conversations"."slack_channel_id", "hidden_conversations"."slack_thread_ts") IN (0, 3)
          ELSE num_nonnulls("hidden_conversations"."session_id", "hidden_conversations"."topic_id", "hidden_conversations"."slack_team_id", "hidden_conversations"."slack_channel_id", "hidden_conversations"."slack_thread_ts") = 0 END) NOT VALID;--> statement-breakpoint
ALTER TABLE "hidden_conversations" DROP CONSTRAINT "hidden_conversations_state_check";--> statement-breakpoint
ALTER TABLE "hidden_conversations" ADD CONSTRAINT "hidden_conversations_state_check" CHECK (num_nonnulls("hidden_conversations"."delete_reason", "hidden_conversations"."delete_after")
          = CASE WHEN "hidden_conversations"."state" = 'hidden' OR "hidden_conversations"."only_session_id" IS NOT NULL THEN 0 ELSE 2 END
        AND ("hidden_conversations"."only_session_id" IS NULL OR "hidden_conversations"."state" <> 'hidden')
        AND ("hidden_conversations"."state" <> 'hidden' OR "hidden_conversations"."delete_by_user_id" IS NULL)
        AND ("hidden_conversations"."state" = 'deleted') = ("hidden_conversations"."deleted_at" IS NOT NULL)
        AND ("hidden_conversations"."state" = 'hidden' OR "hidden_conversations"."deletion_released_at" IS NULL)
        AND ("hidden_conversations"."state" = 'deleted' OR "hidden_conversations"."cleared_at" IS NULL)) NOT VALID;--> statement-breakpoint
-- The releases before this one let every booked deletion go as they start on a
-- database that was started again or restored. That of a session alone stays
-- booked: its row is left as it is, and they start.
CREATE OR REPLACE FUNCTION "hidden_conversations_end_booking"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."only_session_id" IS NOT NULL THEN
    RETURN NULL;
  END IF;
  NEW."deletion_hid" := NULL;
  UPDATE "hidden_sessions" SET "by_deletion" = false
  WHERE "hidden_id" = NEW."id" AND "by_deletion";
  RETURN NEW;
END;
$$;
