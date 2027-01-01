import {
  timelineQuerySchema,
  timelineResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_AGENT_ID, EXAMPLE_SESSION_ID } from "../shared.ts";

export const timelineApi = defineApi({
  readTimeline: {
    method: "get",
    path: "/v1/timeline",
    tag: "Sessions",
    summary: "What happened in the workspace, newest first",
    description:
      "Lists, newest `at` first, what happened after `since` and up to `until` (the server's present time when omitted, answered as `as_of`): a session started (`session_started`), a turn ended (`turn_ended`, with `outcome` `succeeded`, `failed` or `stopped`), a session asked a person for input (`input_requested`, with `request_kind`), and an agent replied in a channel conversation (`conversation_replied`, with no `session_id`). An item carries no message or answer text, only ids, the agent, the time and the session's title. `session_title` is the title `GET /v1/sessions` serves the caller. It is null for an untitled session, for a title withheld because its Slack message was deleted, and for a conversation reply. A session's events are listed when the caller can read the session in `GET /v1/sessions` and it is no preview; a reply is listed for the workspace's owners and for an agent's live managers. Nothing asked for in a private channel or a DM is listed, for any reader, owners included: those are read in the conversation tab. `agent_id` keeps one agent's events; `outcome` keeps only the turns that ended that way. `limit` per page (default 50, at most 100); pass `next_cursor` back as `cursor` with the same `since` and `as_of` as `until` for the next page. It changes nothing.",
    auth: "session",
    query: timelineQuerySchema,
    success: {
      status: 200,
      schema: timelineResponseSchema,
      description: "One page of events.",
      example: {
        items: [
          {
            id: "42",
            kind: "turn_ended",
            at: "2026-10-12T08:30:00Z",
            agent: { id: EXAMPLE_AGENT_ID, name: "release-helper" },
            session_id: EXAMPLE_SESSION_ID,
            session_title: "Release notes for v1.4",
            outcome: "succeeded",
            request_kind: null,
          },
        ],
        next_cursor: null,
        as_of: "2026-10-12T09:00:00Z",
      },
    },
    errors: [400, 401, 403, 503],
    errorNotes: {
      BAD_REQUEST:
        "A query its schema refuses, or a `cursor` this list did not hand out.",
      FORBIDDEN: "The caller is not a cookie session (an API key).",
    },
  },
});
