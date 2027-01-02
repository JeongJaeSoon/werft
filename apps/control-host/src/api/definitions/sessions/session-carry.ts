import {
  carrySessionRequestSchema,
  createSessionResponseSchema,
  listCarriedTurnsResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_RECEIPT_ID, EXAMPLE_SESSION_ID } from "../shared.ts";

export const sessionCarryApi = defineApi({
  carrySession: {
    method: "post",
    path: "/v1/sessions/{id}/carry",
    params: sessionIdParamsSchema,
    timeZone: true,
    tag: "Sessions",
    summary: "Carry a session on in a new one",
    description:
      "Starts a new session of the same agent that takes along what was said in this one, and queues `message` as its turn `1`. Whoever can read the session may carry it on, those who may only view it included; the new session is the caller's own, and the session it carries on is left as it is. Only what people wrote and the agent answered goes along, since the session was last started over; its files, tool calls, results, model and repositories do not. The new session's agent is given the last 100,000 characters of it, and is told when there was more. `GET /v1/sessions/{id}/carried-turns` on the new session reads what went along, and its detail names this one in `carried_from`. This session's detail says in `carry_on` whether the caller could carry it on now.",
    scope: "write",
    body: carrySessionRequestSchema,
    requestExample: {
      message: "Go on from here and write the summary for the team.",
      share_scope: "private",
    },
    success: {
      status: 201,
      schema: createSessionResponseSchema,
      description:
        "The new session and its first turn are stored; `receipt_id` tracks the acceptance.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        turn_id: "1",
        receipt_id: EXAMPLE_RECEIPT_ID,
        receipt_status: "accepted",
        status: "queued",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 422, 503],
    errorCodes: {
      400: ["BAD_REQUEST"],
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: [
        "IDEMPOTENCY_CONFLICT",
        "AGENT_SETTINGS_UNAVAILABLE",
        "AGENT_NOT_RUNNABLE",
        "SOURCE_DELETED",
        "REQUEST_STALE",
      ],
      413: ["PAYLOAD_TOO_LARGE", "STORAGE_LIMIT_EXCEEDED"],
    },
    errorNotes: {
      FORBIDDEN:
        "`details.reason_code` says why: `agent_private` (the caller cannot use the agent), `agent_deleted`, `terminated`, `requester_inactive` (the person who asked for the session is disabled), `preview` (a preview session), `private_channel` (a session of a private channel), and for `share_scope` `workspace`, `not_private` (the session is already seen by others), `stays_private` (the session began from its person's one-to-one conversation and is theirs alone), `no_team` (no team manages the agent) or `not_in_team` (the caller is not in that team). A session whose execution an operator revoked is refused with no reason code.",
      SOURCE_DELETED:
        "The Slack message the session began from, or one its words rest on, was deleted.",
      REQUEST_STALE:
        "`details.reason_code` is `nothing_said`: nothing was said since the session was last started over.",
      UNSUPPORTED_CAPABILITY:
        "Another agent handed the session its work (`handed_work`), or the agent's settings cannot run a new session, as for `POST /v1/sessions`.",
    },
  },
  previewSessionCarry: {
    method: "get",
    path: "/v1/sessions/{id}/carry",
    params: sessionIdParamsSchema,
    tag: "Sessions",
    summary: "What carrying a session on would take along",
    description:
      "Lists, oldest first, what `POST /v1/sessions/{id}/carry` would take along now: what people wrote and the agent answered since the session was last started over, with what it was itself carried on with ahead of it when it never was. Whoever can read the session reads it, signed in or by a person's API key; an agent's key is refused. It does not say whether the session can be carried on; its detail does, in `carry_on`. It changes nothing.",
    scope: "read",
    success: {
      status: 200,
      schema: listCarriedTurnsResponseSchema,
      description: "Everything that would go along.",
      example: {
        items: [
          {
            asked: "Which of these reports is still missing?",
            asked_by: "Example User",
            answered: "The one for the second week.",
            said_at: "2026-10-11T08:12:00Z",
            withheld: false,
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
  listCarriedTurns: {
    method: "get",
    path: "/v1/sessions/{id}/carried-turns",
    params: sessionIdParamsSchema,
    tag: "Messages & turns",
    summary: "What a session carries on from another",
    description:
      "Lists, oldest first, what was said in the session this one carries on: a copy taken when it was started, so it stays when that session goes on, is hidden or is deleted. Whoever can read this session reads it. Empty for a session that carries none on. It changes nothing.",
    scope: "read",
    success: {
      status: 200,
      schema: listCarriedTurnsResponseSchema,
      description: "Everything that went along.",
      example: {
        items: [
          {
            asked: "Which of these reports is still missing?",
            asked_by: "Example User",
            answered: "The one for the second week.",
            said_at: "2026-10-11T08:12:00Z",
            withheld: false,
          },
        ],
      },
    },
    errors: [401, 404, 503],
  },
});
