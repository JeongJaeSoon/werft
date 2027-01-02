SET LOCAL lock_timeout = '5s';--> statement-breakpoint
-- The sessions the cleanup of unused ones hid are deletions booked by Werft
-- from here on, each with the day it had. Nobody sees more or less by it: what
-- was out of sight before and after is compared, and with one difference the
-- upgrade stops here and nothing is changed. A session only told that it would
-- be hidden is in use as any other: its row stays, and nothing reads it.
CREATE TEMPORARY TABLE "out_of_sight_before" ON COMMIT DROP AS
SELECT 'session' AS "kind", c."session_id"::text AS "what", c."purge_after" AS "till" FROM "session_cleanups" c WHERE c."state" IN ('deleted', 'purging', 'purged')
UNION ALL SELECT 'hidden_session', h."session_id"::text || '/' || h."hidden_id"::text, NULL FROM "hidden_sessions" h
UNION ALL SELECT h."state", h."id"::text, h."delete_after" FROM "hidden_conversations" h WHERE h."only_session_id" IS NULL;--> statement-breakpoint
INSERT INTO "hidden_conversations" ("id", "workspace_id", "only_session_id", "state", "reason", "hider_saw", "hidden_at", "deletion_hid")
SELECT gen_random_uuid(), s."workspace_id", s."id", 'delete_scheduled', 'other', false, c."deleted_at", true
FROM "session_cleanups" c JOIN "sessions" s ON s."id" = c."session_id"
WHERE c."state" = 'deleted' AND s."workspace_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "hidden_sessions" h WHERE h."session_id" = c."session_id")
ON CONFLICT DO NOTHING;--> statement-breakpoint
DO $$
DECLARE
  differing integer;
BEGIN
  WITH now_hidden AS (
    SELECT 'session' AS "kind", c."session_id"::text AS "what", c."purge_after" AS "till" FROM "session_cleanups" c WHERE c."state" IN ('deleted', 'purging', 'purged')
    UNION ALL SELECT 'hidden_session', h."session_id"::text || '/' || h."hidden_id"::text, NULL FROM "hidden_sessions" h
    UNION ALL SELECT h."state", h."id"::text, h."delete_after" FROM "hidden_conversations" h WHERE h."only_session_id" IS NULL
  )
  SELECT count(*) INTO differing FROM (
    (TABLE "out_of_sight_before" EXCEPT ALL TABLE now_hidden)
    UNION ALL (TABLE now_hidden EXCEPT ALL TABLE "out_of_sight_before")) d;
  IF differing > 0 THEN
    RAISE EXCEPTION '% conversations or sessions would be hidden, shown or deleted otherwise than before; nothing was changed', differing;
  END IF;
  -- Each session the cleanup hid, and no person, is booked once and no other is.
  SELECT count(*) INTO differing FROM (
    SELECT c."session_id" FROM "session_cleanups" c JOIN "sessions" s ON s."id" = c."session_id"
    WHERE c."state" = 'deleted' AND s."workspace_id" IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM "hidden_sessions" h WHERE h."session_id" = c."session_id")) had
    FULL JOIN (SELECT h."only_session_id" FROM "hidden_conversations" h
      WHERE h."only_session_id" IS NOT NULL) has ON has."only_session_id" = had."session_id"
  WHERE has."only_session_id" IS NULL OR had."session_id" IS NULL;
  IF differing > 0 THEN
    RAISE EXCEPTION '% unused sessions were not taken over as they were; nothing was changed', differing;
  END IF;
END $$;
