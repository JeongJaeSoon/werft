import {
  listConversationRepliesQuerySchema,
  listConversationRepliesResponseSchema,
  overviewQuerySchema,
  overviewResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import {
  EXAMPLE_AGENT_ID,
  EXAMPLE_ROUTINE,
  EXAMPLE_USER_ID,
} from "../shared.ts";

export const overviewApi = defineApi({
  readOverview: {
    method: "get",
    path: "/v1/overview",
    tag: "Sessions",
    summary: "What was done today and what stands now",
    description:
      "What the console's overview shows. `day` counts what was done at or after `since`; `agents` splits the same figures by agent, the last to work first. A workspace owner reads them of every agent, anyone else of the agents they administer. Only sessions and conversations the caller can read are counted, named or dated, so each figure is as long as the list it stands for: `finished`, `failed`, `running` and `queued` that of `GET /v1/sessions` with `finished_since`, `failed_since` or `status` (and `relation=administered` for anyone but a workspace owner), `replies` that of `GET /v1/conversation-replies`. A session is in `finished` or `failed` once, by its last turn that ended. Costs and execution slots are not told here. It changes nothing.",
    auth: "session",
    query: overviewQuerySchema,
    success: {
      status: 200,
      schema: overviewResponseSchema,
      description: "The day's figures, and what waits for a person.",
      example: {
        day: {
          finished: 12,
          finished_without_asking: 9,
          failed: 1,
          replies: 34,
          running: 2,
          queued: 0,
        },
        agents: [
          {
            agent: { id: EXAMPLE_AGENT_ID, name: "release-helper" },
            finished: 12,
            failed: 1,
            replies: 34,
            running: 2,
            last_active_at: "2026-10-12T08:30:00Z",
          },
        ],
        long_waits: {
          sessions: 1,
          oldest_at: "2026-10-12T07:10:00Z",
          people: [
            { user_id: EXAMPLE_USER_ID, display_name: "Ada", sessions: 1 },
          ],
        },
        stopped_routines: [
          {
            id: EXAMPLE_ROUTINE.id,
            name: "Nightly dependency check",
            agent: { id: EXAMPLE_AGENT_ID, name: "release-helper" },
            paused_reason: "misses",
          },
        ],
      },
    },
    errors: [400, 401, 403, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
    },
  },
  listConversationReplies: {
    method: "get",
    path: "/v1/conversation-replies",
    tag: "Sessions",
    summary: "The messages agents answered in a conversation",
    description:
      "Lists, the last first, the messages an agent answered at or after `since` where they were asked, with no session. A workspace owner reads every agent's, anyone else those of the agents they administer, and either only of the conversations they may see: public channels, the private channels they are in now, and their own DMs. An item says when, where and who asked, never what was said; read the turn itself with `GET /v1/agents/{id}/conversation-turns/{turn_id}`. `agent_id` keeps one agent's. `limit` per page (default 50, at most 100); pass `next_cursor` back as `cursor` with the same `since` for the next page. It changes nothing.",
    auth: "session",
    query: listConversationRepliesQuerySchema,
    success: {
      status: 200,
      schema: listConversationRepliesResponseSchema,
      description: "One page of answered messages.",
      example: {
        items: [
          {
            id: "0b9d6f7e-3c1a-4f58-8e2d-7a4c5b6d8e90",
            at: "2026-10-12T08:30:00Z",
            agent: { id: EXAMPLE_AGENT_ID, name: "release-helper" },
            place: "channel",
            slack_channel: { name: "releases", is_private: false },
            requester: { kind: "user", user_id: EXAMPLE_USER_ID },
          },
        ],
        next_cursor: null,
        people: [
          { user_id: EXAMPLE_USER_ID, display_name: "Ada", active: true },
        ],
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
