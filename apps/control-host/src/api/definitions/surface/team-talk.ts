import {
  agentIdParamsSchema,
  dmTaskDraftParamsSchema,
  listTeamThreadsQuerySchema,
  listTeamThreadsResponseSchema,
  postTeamTalkMessageRequestSchema,
  postTeamTalkMessageResponseSchema,
  readTeamTalkQuerySchema,
  readTeamTalkResponseSchema,
  startDmTaskDraftRequestSchema,
  startDmTaskDraftResponseSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";

export const teamTalkApi = defineApi({
  readTeamTalk: {
    method: "get",
    path: "/v1/agents/{id}/team-talk",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The agent's talk with the team that manages it",
    description:
      "What stands in the one talk the agent has with the team that manages it, the newest `limit` items (default 50, at most 100), oldest first. Pass `next_cursor` back as `cursor` for the ones before; it is null when there are none. A cursor that does not decode answers 400. Everyone inside the agent reads and writes in the same talk: those of its team, of a team added to it, its named managers and the workspace's owners. An item's `kind` is `message`, `answer` or `request`. A `message` has its `author`, `body`, `turns` and `not_started` as GET /v1/agents/{id}/dm/topics/{topic_id} gives a web message's, and `threads`: the threads it went to that the caller sees, empty for one answered in the talk. An `answer` is what a thread's work answered a message of the talk with, `denied` being true on one whose turn ended because a person refused what it asked to do, and a `request` a permission or a question it asked for one, `open` while it can still be answered; the work of a session the caller may not read is left out. `open` is true while the agent is still to answer: read again until it is false. A team has a talk of its own with the agent: once another team manages the agent its talk is the one read here, empty at first, and the one before is read again when its team manages the agent again. With nothing said yet, the page is empty and nothing is created. To anyone outside the agent, and for an agent no team manages, it answers 404. A signed-in person only; API keys are refused. It changes nothing.",
    auth: "session",
    query: named("ReadTeamTalkQuery", readTeamTalkQuerySchema),
    success: {
      status: 200,
      schema: readTeamTalkResponseSchema,
      description: "A page of the talk, oldest first.",
      example: {
        team: {
          id: "019a0000-0000-7000-8000-000000000011",
          name: "Platform",
        },
        topic_id: "019a0000-0000-7000-8000-0000000000d1",
        items: [
          {
            kind: "message",
            id: "019a0000-0000-7000-8000-0000000000e1",
            author: {
              id: "019a0000-0000-7000-8000-000000000021",
              name: "Mina",
            },
            threads: [
              {
                topic_id: "019a0000-0000-7000-8000-0000000000d2",
                session_id: "019a0000-0000-7000-8000-0000000000f1",
              },
            ],
            sent_at: "2026-12-07T05:02:00.000Z",
            body: "Compare the staging and production settings.",
            body_state: null,
            not_started: null,
            turns: [],
          },
          {
            kind: "answer",
            id: "019a0000-0000-4000-8000-0000000000a1",
            topic_id: "019a0000-0000-7000-8000-0000000000d2",
            session_id: "019a0000-0000-7000-8000-0000000000f1",
            turn_id: "1",
            sent_at: "2026-12-07T05:09:00.000Z",
            status: "completed",
            text: "Two settings differ: …",
          },
        ],
        next_cursor: null,
        open: false,
        rollout_on: true,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  listTeamThreads: {
    method: "get",
    path: "/v1/agents/{id}/team-talk/threads",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The threads of the agent's talk with its team",
    description:
      "The work asked for in the agent's talk with its team, and in the Slack channels it is in, `limit` per page (default 50, at most 100): first those whose `group` is `waiting` (the work waits for an answer the caller may give), then `working` (it runs, is queued, or waits for someone else), then `resting`, then `ended` (it takes no more messages), each the latest `last_activity_at` first. With `group`, that group alone. Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode answers 400. `session` is the work with its title and what a session's summary says of its state. `place` says where it was asked for: `talk` with its `topic_id`, or `channel` with the channel's `id` and its `name`, null while it is not known. `counts` says how many there are in each group whatever `group` and the page are; `resting`, then `ended`, are counted up to 1,001 in all, which says there are more than 1,000. A thread the caller may not see, and one an owner hid, is in no item, count or cursor. Work with no conversation, a person's own DM's and an API key's are not listed: GET /v1/sessions has them. To anyone outside the agent, and for an agent no team manages, it answers 404. A signed-in person only; API keys are refused. It changes nothing.",
    auth: "session",
    query: listTeamThreadsQuerySchema,
    success: {
      status: 200,
      schema: listTeamThreadsResponseSchema,
      description: "A page of the threads the caller sees.",
      example: {
        items: [
          {
            session: {
              id: "019a0000-0000-7000-8000-0000000000f1",
              title: "Staging and production settings",
              status: "idle",
              admission_state: "active",
              pause_reason: null,
              state: "idle",
              awaiting: [],
              last_turn_cut_off: false,
              closed_unfinished: false,
              background_work: null,
            },
            group: "resting",
            started_at: "2026-12-07T05:02:00.000Z",
            last_activity_at: "2026-12-07T05:09:00.000Z",
            place: {
              kind: "talk",
              topic_id: "019a0000-0000-7000-8000-0000000000d2",
            },
          },
        ],
        next_cursor: null,
        counts: { waiting: 0, working: 0, resting: 1, ended: 0 },
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  postTeamTalkMessage: {
    method: "post",
    path: "/v1/agents/{id}/team-talk/messages",
    params: agentIdParamsSchema,
    timeZone: true,
    tag: "Agents",
    summary: "Write to the agent in its talk with its team",
    description:
      "Writes a message from the signed-in person to the agent in its talk with the team that manages it. The talk is made on the first message. Whoever may read the talk may write in it, and whether the agent takes one-to-one conversations is not asked. `client_message_id` keys the message per agent and person, with no expiry: sent again with the same `body` and `file_ids` it answers the same message and starts no second turn; with another of either, or once sent in another conversation with the agent, it answers 409 `IDEMPOTENCY_CONFLICT` and keeps nothing. `body` and `file_ids` are as POST /v1/agents/{id}/dm/messages takes them. A message taken is kept, and becomes a turn queued for the agent, paid from the agent's monthly budget: the agent answers it in the talk, says nothing where nothing is asked of it, or opens a thread, a session that the talk's readers see; read GET /v1/agents/{id}/team-talk for what came of it. `not_started` is null when its turn is queued, or why no turn started; such a message stays, and sending it again under its `client_message_id` once nothing stops it starts it. To anyone outside the agent, and for an agent no team manages, it answers 404 and keeps nothing. A signed-in person only; API keys are refused before the body is read.",
    auth: "session",
    body: postTeamTalkMessageRequestSchema,
    requestExample: {
      client_message_id: "web-6f1c2a",
      body: "How is the staging deploy configured?",
    },
    success: {
      status: 201,
      schema: postTeamTalkMessageResponseSchema,
      description:
        "Taken, or the same message again for a `client_message_id` sent before with the same body and `file_ids`.",
      example: {
        id: "019a0000-0000-7000-8000-0000000000e1",
        not_started: null,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: ["AGENT_NOT_RUNNABLE", "IDEMPOTENCY_CONFLICT", "REQUEST_STALE"],
    },
    errorNotes: {
      AGENT_NOT_RUNNABLE:
        "Here `details.reason_code` is `agent_budget_zero` (its monthly budget is 0). Nothing is kept.",
      IDEMPOTENCY_CONFLICT:
        "Here the key is `client_message_id`, sent before with another `body` or `file_ids`, or in another conversation with the agent.",
      REQUEST_STALE:
        "Here `details.reason_code` is `file_unavailable`: a file of `file_ids` is not the caller's own upload, or another message has it. Nothing is kept.",
      NOT_FOUND:
        "The caller is not inside the agent, no team manages it, or it is not there.",
    },
    idempotent: false,
  },
  startTeamTalkTaskDraft: {
    method: "post",
    path: "/v1/agents/{id}/team-talk/task-drafts/{turn_id}/start",
    params: dmTaskDraftParamsSchema,
    tag: "Agents",
    summary: "Start the task a message's draft says in the team's talk",
    description:
      "Starts the work of the caller's own message in the agent's talk with its team whose turn's `task_draft` is `open`: a thread opens in the talk and is given `text`, letter for letter, as what the person asked. `text`, `draft` and the answer are as POST /v1/agents/{id}/dm/task-drafts/{turn_id}/start has them. Others who read the talk see the draft and may not start it: a turn that has no draft, or whose message is another person's, answers 404 alike. A signed-in person only; API keys are refused.",
    auth: "session",
    body: startDmTaskDraftRequestSchema,
    requestExample: {
      draft:
        "Update the staging deploy guide.\n\nThe guide names the new host.",
      text: "Update the staging deploy guide.\n\nThe guide names the new host.",
    },
    success: {
      status: 202,
      schema: startDmTaskDraftResponseSchema,
      description: "Accepted: its session is about to open.",
      example: { state: "accepted" },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "Here the draft is not the one shown, or can no longer be started (`details.reason_code: task_draft_changed`): read the talk again.",
      NOT_FOUND: "The caller has no such draft in the talk.",
    },
    idempotent: false,
  },
});
