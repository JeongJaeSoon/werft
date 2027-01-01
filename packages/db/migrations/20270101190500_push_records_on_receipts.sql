-- Puts what only the tables of push approval say on receipts, which outlast
-- them: that a push asked for was never made, or was made and its pull request
-- was not opened, with who asked, for which branch, when and the code of why.
-- Ids and codes only. A receipt outlasts its session and these rows do not, so
-- the words in them (a title, a body, a reason a person wrote, a message) stay
-- where they are, and go with the session.
--
-- A request has receipts already: of the ask, of who or what decided it, and
-- of a push that was tried. Each row here is one of those with none. A receipt
-- made from a row takes the row's id, or one worked out from it, so a row
-- never makes two. The old rows stay as they are.
--
-- Deleting a session deletes its rows in those tables too. Their sessions rows
-- stay when that is done, so no foreign key does it: this trigger does, until
-- the tables are dropped. A request's follow-up goes by its own foreign key.
CREATE OR REPLACE FUNCTION "session_cleanups_purge_old_pushes"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "pull_requests" SET "push_request_id" = NULL
    WHERE "session_id" = NEW."session_id" AND "push_request_id" IS NOT NULL;
  DELETE FROM "push_intents" WHERE "session_id" = NEW."session_id";
  DELETE FROM "push_requests" WHERE "session_id" = NEW."session_id";
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE OR REPLACE TRIGGER "session_cleanups_purge_old_pushes" AFTER UPDATE OF "state" ON "session_cleanups" FOR EACH ROW WHEN (NEW."state" = 'purged' AND OLD."state" <> 'purged') EXECUTE FUNCTION "session_cleanups_purge_old_pushes"();--> statement-breakpoint
-- Asked for in a turn, and ended before it was a request. One an update ended
-- has the nearest code its column takes; the session's own record says it was
-- the update, and when.
INSERT INTO "receipts" ("id", "owner_id", "operation", "target_ref", "status", "result", "error", "actor", "created_at", "updated_at")
SELECT i."id", i."owner_id", 'request_push',
  jsonb_build_object('session_id', i."session_id", 'turn_id', t."sequence"::text, 'request_id', NULL),
  'failed',
  jsonb_build_object('push_request_id', NULL, 'action', NULL, 'verdict', 'refuse',
    'refusal', CASE WHEN i."status" IN ('deferred', 'pinned') OR s."reason" = 'server_updated' THEN 'server_updated' ELSE i."refusal_code" END,
    'repository_id', i."repository_id", 'checkpoint_revision', i."pinned_revision",
    'git_commit', NULL, 'target_branch', i."target_branch"),
  '{"code": "BACKEND_UNAVAILABLE", "message": "Nothing was pushed."}',
  i."actor", ended."at", ended."at"
FROM "push_intents" i
JOIN "turns" t ON t."id" = i."turn_id"
LEFT JOIN "session_pushes" s ON s."id" = i."id"
CROSS JOIN LATERAL (SELECT coalesce(i."settled_at", s."ended_at", now()) AS "at") ended
WHERE i."status" <> 'requested'
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint
-- A request an update ended before it was sent, still waiting for a decision
-- or for its push; and a push found on GitHub after an update, which was made.
-- One that was being sent is on the session's record, whose end writes its
-- receipt.
INSERT INTO "receipts" ("id", "owner_id", "operation", "target_ref", "status", "result", "error", "created_at", "updated_at")
SELECT p."id", p."owner_id",
  CASE p."state" WHEN 'requested' THEN 'resolve_push' ELSE 'push' END,
  jsonb_build_object('session_id', p."session_id", 'turn_id', NULL, 'request_id', p."id"),
  CASE p."state" WHEN 'pushed' THEN 'succeeded' ELSE 'failed' END::"receipt_status",
  jsonb_build_object('push_request_id', p."id", 'action', NULL,
    'verdict', CASE p."state" WHEN 'pushed' THEN 'allow' ELSE 'refuse' END,
    'refusal', CASE p."state" WHEN 'requested' THEN 'push_approval_removed' WHEN 'approved' THEN 'server_updated' END,
    'repository_id', p."repository_id", 'checkpoint_revision', p."checkpoint_revision",
    'git_commit', p."git_commit", 'target_branch', p."target_branch", 'approved_by', p."decided_by"),
  CASE WHEN p."state" <> 'pushed' THEN '{"code": "BACKEND_UNAVAILABLE", "message": "Nothing was pushed."}'::jsonb END,
  ended."at", ended."at"
FROM "push_requests" p
LEFT JOIN "session_pushes" s ON s."id" = p."id"
CROSS JOIN LATERAL (SELECT coalesce(p."finished_at", s."ended_at", now()) AS "at") ended
WHERE p."state" IN ('requested', 'approved') OR (p."state" = 'pushed' AND p."push_receipt_id" IS NULL)
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint
-- Pushed, and its pull request not opened, or not known to be.
INSERT INTO "receipts" ("id", "owner_id", "operation", "target_ref", "status", "result", "error", "actor", "created_at", "updated_at")
SELECT overlay(overlay(md5('pull request of ' || p."id") PLACING '4' FROM 13) PLACING 'a' FROM 17)::uuid,
  p."owner_id", 'open_pull_request',
  jsonb_build_object('session_id', p."session_id", 'turn_id', NULL, 'request_id', p."id"),
  'failed',
  jsonb_build_object('push_request_id', p."id", 'verdict', 'refuse',
    'refusal', CASE WHEN p."pr_state" IN ('due', 'opening') THEN 'server_updated' ELSE p."pr_error" END,
    'repository_id', p."repository_id", 'number', p."pr_verified_number", 'url', NULL,
    'head', p."target_branch", 'base', NULL, 'created', NULL)
    || CASE WHEN p."pr_state" IN ('opening', 'uncertain') THEN '{"unanswered": true}' ELSE '{}' END::jsonb,
  '{"code": "BACKEND_UNAVAILABLE", "message": "The pull request was not opened, or is not known to be."}',
  p."requested_by", ended."at", ended."at"
FROM "push_requests" p
LEFT JOIN "session_pushes" s ON s."id" = p."id"
CROSS JOIN LATERAL (SELECT coalesce(p."pr_ended_at", s."ended_at", p."finished_at", p."created_at") AS "at") ended
WHERE p."state" = 'pushed' AND p."pr_state" <> 'opened'
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint
-- Which agents had a workspace's API connection on, from before every agent
-- used all of them. Nothing reads it. Turning one on left a receipt; one
-- without is given it, and then the rows go.
INSERT INTO "receipts" ("id", "owner_id", "operation", "target_ref", "status", "result", "actor", "created_at", "updated_at")
SELECT gen_random_uuid(), a."workspace_id"::text, 'set_agent_api_connection',
  jsonb_build_object('resource', jsonb_build_object('kind', 'workspace', 'id', a."workspace_id"), 'workspace_id', a."workspace_id"),
  'succeeded',
  jsonb_build_object('connection_id', a."connection_id", 'agent_id', a."agent_id", 'enabled', true),
  CASE WHEN a."enabled_by_user_id" IS NOT NULL THEN jsonb_build_object(
    'principal', jsonb_build_object('kind', 'user', 'id', a."enabled_by_user_id"), 'actor_user_id', a."enabled_by_user_id", 'agent_id', NULL) END,
  a."enabled_at", a."enabled_at"
FROM "agent_api_connections" a
WHERE NOT EXISTS (SELECT 1 FROM "receipts" r
  WHERE r."owner_id" = a."workspace_id"::text AND r."operation" = 'set_agent_api_connection'
    AND r."result" ->> 'connection_id' = a."connection_id"::text AND r."result" ->> 'agent_id' = a."agent_id"::text
    AND r."result" ->> 'enabled' = 'true');--> statement-breakpoint
DELETE FROM "agent_api_connections";
