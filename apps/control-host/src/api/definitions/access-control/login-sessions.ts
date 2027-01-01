import {
  listLoginSessionsResponseSchema,
  loginSessionParamsSchema,
  revokeOtherLoginSessionsResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const loginSessionsApi = defineApi({
  listLoginSessions: {
    method: "get",
    path: "/v1/auth/me/login-sessions",
    tag: "Auth",
    summary: "The signed-in user's own live sign-ins",
    description:
      "Every session of the signed-in user that is neither ended nor expired, the one that sent the request marked `current`: the browser's user agent as sent at sign-in, how it signed in (`login_method`, null for a session made before sessions recorded it), when it began, when it was last used and when it expires (`expires_at` is the sliding expiry, or the end of the installation's maximum for a sign-in when that comes first). `last_seen_at` moves at most once an hour and is null until it first does. Ordered by `last_seen_at`, most recent first and null last, then by `created_at`, newest first. No address or place is stored, so none is returned. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: listLoginSessionsResponseSchema,
      description: "The user's live sign-ins.",
      example: {
        sessions: [
          {
            id: "3f2a6c1e-8b4d-4e7a-9c10-5d6e7f8a9b0c",
            current: true,
            user_agent:
              "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
            login_method: {
              kind: "oidc",
              provider_display_name: "Example IdP",
            },
            created_at: "2026-10-11T09:00:00Z",
            last_seen_at: "2026-10-12T08:30:00Z",
            expires_at: "2026-10-26T08:30:00Z",
          },
        ],
      },
    },
    errors: [401, 403, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
    },
  },
  revokeLoginSession: {
    method: "delete",
    path: "/v1/auth/me/login-sessions/{id}",
    params: loginSessionParamsSchema,
    parameters: {
      id: "The id of one of the caller's own live sign-ins, from GET /v1/auth/me/login-sessions.",
    },
    tag: "Auth",
    summary: "End one of the signed-in user's sign-ins",
    description:
      "Ends the session at once: its cookie answers 401 from the next request. Ending the session that sent the request also clears its cookie. No recent sign-in is asked for, so a session left open elsewhere can be ended from any of the user's sessions. Writes no receipt, as logout writes none.",
    auth: "session",
    success: {
      status: 204,
      description: "The session is ended.",
    },
    errors: [401, 403, 404, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
      NOT_FOUND:
        "The user has no live session with this id: another user's session answers the same.",
    },
    idempotent: false,
  },
  revokeOtherLoginSessions: {
    method: "post",
    path: "/v1/auth/me/login-sessions/revoke-others",
    tag: "Auth",
    summary: "End every sign-in of the user but this one",
    description:
      "Ends every live session of the signed-in user except the one that sent the request, and answers how many it ended: none when there were no others. No recent sign-in is asked for. Writes no receipt, as logout writes none.",
    auth: "session",
    success: {
      status: 200,
      schema: revokeOtherLoginSessionsResponseSchema,
      description: "How many sessions ended.",
      example: { sessions_revoked: 2 },
    },
    errors: [401, 403, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
    },
    idempotent: false,
  },
});
