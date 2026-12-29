-- Puts the pushes of push approval that are only in its own tables on their
-- sessions' record, as nothing reads those tables any more. A push keeps the
-- id of the request or intent it was, by which every release since v0.6.20
-- puts it there too: one is never on record twice, whichever release did it
-- first and however often this runs. One already there is left out before its
-- turn is looked for, which reads every intent. The old rows stay as they are.
--
-- One that got to GitHub is on record as pushed, and says so when its pull
-- request was still to be opened. One that waited for a decision or for its
-- turn to end was not sent, and nothing will send it. Whether one that was
-- being sent got there is not known. One that was rejected or failed has its
-- receipt, and was never on this record.
INSERT INTO "session_pushes" ("id", "owner_id", "session_id", "turn_sequence", "request_id", "actor", "repository_id", "ref", "previous_commit", "commit", "state", "reason", "sent_at", "ended_at")
SELECT p."id", p."owner_id", p."session_id",
  (SELECT t."sequence" FROM "push_intents" i JOIN "turns" t ON t."id" = i."turn_id"
    WHERE i."push_request_id" = p."id" LIMIT 1),
  p."id"::text, p."requested_by", p."repository_id",
  'refs/heads/' || p."target_branch", r."result" ->> 'previous_commit',
  p."git_commit", ended."state", ended."reason",
  -- The next turn of the session is told of one that ended now.
  CASE WHEN ended."was_over" THEN coalesce(p."finished_at", p."created_at") ELSE now() END,
  CASE WHEN ended."was_over" THEN coalesce(p."finished_at", p."created_at")
    WHEN ended."state" = 'sent' THEN NULL ELSE now() END
FROM "push_requests" p
LEFT JOIN "receipts" r ON r."id" = p."push_receipt_id"
CROSS JOIN LATERAL (SELECT
  CASE p."state" WHEN 'pushed' THEN 'pushed' WHEN 'pushing' THEN 'sent' ELSE 'refused' END AS "state",
  CASE WHEN p."state" IN ('requested', 'approved') THEN 'server_updated'
    WHEN p."state" = 'pushed' AND p."pr_state" = 'due' THEN 'pull_request_not_opened'
    WHEN p."state" = 'pushed' AND p."pr_state" = 'opening' THEN 'pull_request_unknown' END AS "reason",
  p."state" = 'pushed' AND coalesce(p."pr_state" NOT IN ('due', 'opening'), true) AS "was_over") ended
WHERE p."state" IN ('requested', 'approved', 'pushing', 'pushed')
  AND NOT EXISTS (SELECT 1 FROM "session_pushes" s WHERE s."id" = p."id")
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint
INSERT INTO "session_pushes" ("id", "owner_id", "session_id", "turn_sequence", "request_id", "actor", "repository_id", "ref", "state", "reason", "sent_at", "ended_at")
SELECT i."id", i."owner_id", i."session_id", t."sequence", i."id"::text, i."actor", i."repository_id",
  'refs/heads/' || i."target_branch", 'refused', 'server_updated', now(), now()
FROM "push_intents" i
JOIN "turns" t ON t."id" = i."turn_id"
WHERE i."status" IN ('deferred', 'pinned')
  AND NOT EXISTS (SELECT 1 FROM "session_pushes" s WHERE s."id" = i."id")
ON CONFLICT ("id") DO NOTHING;
