import {
  listSessionHandoffsResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_AGENT_ID, EXAMPLE_SESSION_ID } from "../shared.ts";

export const sessionHandoffsApi = defineApi({
  listSessionHandoffs: {
    method: "get",
    path: "/v1/sessions/{id}/handoffs",
    params: sessionIdParamsSchema,
    tag: "Sessions",
    summary: "The work agents handed each other in the session",
    description:
      "Lists what the session's agent handed to other agents (`given`, oldest first) and the work another agent handed the session (`received`, null when none did). Each handoff names both agents, where it stands (`state`: `opening` before its session starts, `working`, `asking` while the agent waits for the giver's answer, `held` while both wait for a person to write, `ended`, with why in `end_reason`; `waits_for_person` is true while the session that does the work waits for a person to allow or answer something, and absent otherwise), and what the two wrote to each other in order: the giver writes `request` and `answer`, the other agent `question`, `decline` and `result`. `giver.turn_id` is the turn the work was handed on in; it, `giver.session_id` and `giver.session_title` are null when a conversation handed it on, and the title alone also when the session has none or its source was deleted. `piece` is there when the agent split its own work and both sides are it: `queued` is true until the piece's first turn starts. For a caller who may not see the session a piece was split off, `giver.session_id`, `giver.session_title` and `giver.turn_id` are null. `receiver.session` is the session that does the work, null before it starts, and `cost_usd` is null for a caller who is not told that session's cost. What was written goes with that session: for a caller who may not see it now, `readable` is false, `title`, `messages` and `receiver.session` are null, only `message_count` tells how much was said, and `waits_for_person` never says what is asked. An agent the caller is not told of has `agent_id` and `name` null and `agent_hidden` true. A `text` is null once what it was written from is deleted, and so is the title. Whoever may read the session may read this and is refused alike. It changes nothing.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: listSessionHandoffsResponseSchema,
      description: "The session's handoffs as they stand now.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        received: null,
        given: [
          {
            id: "5d1c8e2a-7f40-4b9d-8e63-0a2b4c6d8e1f",
            state: "ended",
            end_reason: "done",
            readable: true,
            title: "Release notes for 3.21",
            giver: {
              agent_id: EXAMPLE_AGENT_ID,
              name: "Release helper",
              session_id: EXAMPLE_SESSION_ID,
              session_title: "Prepare 3.21",
              turn_id: "1",
            },
            receiver: {
              agent_id: "2b7e9c14-3a5d-4f80-9c21-6d8e0f1a2b3c",
              name: "Docs keeper",
              session: {
                id: "9e3a5c71-0b2d-4f68-8a94-1c3e5d7f9b20",
                status: "idle",
                cost_usd: "0.580000",
              },
            },
            created_at: "2026-10-11T08:00:09Z",
            ended_at: "2026-10-11T08:14:30Z",
            message_count: 2,
            messages: [
              {
                id: "71f0a3c5-8d2e-4b6a-9c17-5e4d3f2a1b09",
                kind: "request",
                text: "Draft the release notes for 3.21. Customer-visible changes only.",
                created_at: "2026-10-11T08:00:09Z",
              },
              {
                id: "82a1b4d6-9e3f-4c7b-8d28-6f5e4a3b2c10",
                kind: "result",
                text: "The draft is written: 9 changes customers will see.",
                created_at: "2026-10-11T08:14:30Z",
              },
            ],
          },
        ],
      },
    },
    errors: [401, 404, 503],
  },
});
