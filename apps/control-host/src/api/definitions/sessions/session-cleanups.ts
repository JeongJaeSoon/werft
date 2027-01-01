import {
  listSessionCleanupsQuerySchema,
  listSessionCleanupsResponseSchema,
  restoreSessionCleanupParamsSchema,
  restoreSessionCleanupResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import {
  EXAMPLE_AGENT_ID,
  EXAMPLE_SESSION_ID,
  EXAMPLE_USER_ID,
} from "../shared.ts";

export const sessionCleanupsApi = defineApi({
  listSessionCleanups: {
    method: "get",
    path: "/v1/workspace/session-cleanups",
    tag: "Owner",
    summary: "The sessions soon to be hidden as unused, hidden, or kept",
    description:
      "Owners. `state=notified` lists the sessions told they are soon hidden, soonest first (one whose `delete_after` is null, its notice's Slack line not yet seen sent or seen not to go, comes last); `state=deleted` the ones hidden, with those whose content is being deleted, soonest deletion first, each with its `cause`; `state=deferred` the ones put off because a push request or a recovery decision was still open. `restorable` is true while `POST /v1/workspace/session-cleanups/{session_id}/restore` can still bring a session back. `title`, `agent_id`, `requested_by_user_id` and `slack_permalink` are null for a session the caller may not read. `counts` counts the workspace's sessions in each state, whatever the page. No turn's content is in it. It changes nothing.",
    auth: "session",
    query: listSessionCleanupsQuerySchema,
    success: {
      status: 200,
      schema: listSessionCleanupsResponseSchema,
      description: "One page of the list asked for, and the counts.",
      example: {
        counts: { notified: 1, deleted: 0, purging: 0, purged: 3, deferred: 0 },
        items: [
          {
            session_id: EXAMPLE_SESSION_ID,
            state: "notified",
            cause: "unused",
            title: "Fix the flaky checkout test",
            agent_id: EXAMPLE_AGENT_ID,
            requested_by_user_id: EXAMPLE_USER_ID,
            slack_permalink: null,
            last_used_at: "2026-08-02T09:00:00Z",
            notified_at: "2026-11-02T09:00:00Z",
            delete_after: "2026-11-09T09:00:00Z",
            slack_notice: "sent",
            deleted_at: null,
            purge_after: null,
            restorable: false,
            deferred_at: null,
            deferred_reason: null,
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 503],
  },
  restoreSessionCleanup: {
    method: "post",
    path: "/v1/workspace/session-cleanups/{session_id}/restore",
    params: restoreSessionCleanupParamsSchema,
    tag: "Owner",
    summary: "Bring back a session the unused-session cleanup hid",
    description:
      "Owners, signed in. Brings back, as it was, a session the cleanup hid, while its `purge_after` has not passed: it reads and lists again, and nothing of the session itself changes. Writes a `restore_inactive_session` receipt. A session already restored answers as it was, with the time it was restored and no new receipt. A session that is not hidden (told only, or its content being deleted or gone), or whose restore time ran out, answers 409 `REQUEST_STALE` with `details.reason_code` `not_restorable` and its cleanup `details.state` (null when the cleanup never named it).",
    auth: "session",
    success: {
      status: 200,
      schema: restoreSessionCleanupResponseSchema,
      description: "The session is back, since `restored_at`.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        state: "restored",
        restored_at: "2026-11-12T10:30:00Z",
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REQUEST_STALE"] },
    idempotent: false,
  },
});
