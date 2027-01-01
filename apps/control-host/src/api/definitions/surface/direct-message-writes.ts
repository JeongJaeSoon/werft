import {
  agentIdParamsSchema,
  dmMessageParamsSchema,
  dmTaskDraftParamsSchema,
  moveDmMessageRequestSchema,
  moveDmMessageResponseSchema,
  postDmMessageRequestSchema,
  postDmMessageResponseSchema,
  resendDmMirrorResponseSchema,
  startDmTaskDraftRequestSchema,
  startDmTaskDraftResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

const MESSAGES_MESSAGE_ID_PARAMETER =
  "The message's `id`, as POST /v1/agents/{id}/dm/messages or a topic's read gives it.";

export const directMessageWritesApi = defineApi({
  postDmMessage: {
    method: "post",
    path: "/v1/agents/{id}/dm/messages",
    params: agentIdParamsSchema,
    timeZone: true,
    tag: "Agents",
    summary: "Write to the agent in the caller's own DM",
    description:
      "Writes a message from the signed-in person to the agent in their own DM: with `topic_id` null in the DM itself, one talk that goes on, otherwise in that topic of the caller's DM with the agent. The DM is made on the first message. `client_message_id` keys the message per agent and person, with no expiry: sent again with the same `body`, `file_ids` and `topic_id` it answers the same message and starts no second turn; with another of any, or once sent in another conversation with the agent, it answers 409 `IDEMPOTENCY_CONFLICT` and keeps nothing; null and the talk's own topic are the same one. While one-to-one conversations are off, a key sent before answers 409 `dm_off` as a new one does, not its message. `body` is 1 to 16,000 characters, as a turn's input takes it, holding no NUL and no lone surrogate (400), which the database would not keep as sent. `file_ids` are the caller's uploads from POST /v1/files that go with it, up to 20; with one, `body` may be empty. Their names go under `body` on a line of their own and count toward its length. The conversation reads those names alone: a session it starts gets the files. A message taken is kept, and becomes a turn of its topic queued for the agent, paid from the agent's monthly budget; read GET /v1/agents/{id}/dm/topics/{topic_id} for its answer. The answer has the message's `id`, its `topic_id` and `seq` (from 1 in the topic), `mirror` (its Slack mirror: `pending`, or `not_target` with no Slack account linked) and `not_started`: null when its turn is queued, or why no turn started, in the words of the topic's read (`agent_paused`, `rollout_not_on`, `no_active_settings`, …); such a message stays, and sending it again under its `client_message_id` once nothing stops it starts it. Who may not use the agent is refused before anything is kept: 403 with `details.reason_code` `agent_private` when they may see the agent, 404 as for an agent never there when they may not. While the agent's one-to-one conversations are off it answers 409 `AGENT_NOT_RUNNABLE` with `details.reason_code` `dm_off` and keeps nothing, no DM made either. A signed-in person only; API keys are refused before the body is read.",
    auth: "session",
    body: postDmMessageRequestSchema,
    requestExample: {
      topic_id: null,
      client_message_id: "web-6f1c2a",
      body: "How is the staging deploy configured?",
    },
    success: {
      status: 201,
      schema: postDmMessageResponseSchema,
      description:
        "Taken, or the same message again for a `client_message_id` sent before with the same body, `file_ids` and `topic_id`.",
      example: {
        id: "019a0000-0000-7000-8000-0000000000e1",
        topic_id: "019a0000-0000-7000-8000-0000000000d1",
        seq: 1,
        mirror: "not_target",
        not_started: null,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: ["AGENT_NOT_RUNNABLE", "IDEMPOTENCY_CONFLICT", "REQUEST_STALE"],
    },
    errorNotes: {
      AGENT_NOT_RUNNABLE:
        "Here `details.reason_code` is `dm_off` (the agent's one-to-one conversations are off) or `agent_budget_zero` (its monthly budget is 0). Nothing is kept.",
      IDEMPOTENCY_CONFLICT:
        "Here the key is `client_message_id`, sent before with another `body`, `file_ids` or `topic_id`, or in another conversation with the agent.",
      REQUEST_STALE:
        "Here `details.reason_code` is `file_unavailable`: a file of `file_ids` is not the caller's own upload, or another message has it. Nothing is kept.",
      NOT_FOUND:
        "The agent is not there or the caller may not see it, or `topic_id` is not a topic of the caller's DM with it.",
    },
    idempotent: false,
  },
  resendDmMirror: {
    method: "post",
    path: "/v1/agents/{id}/dm/messages/{message_id}/mirror",
    params: dmMessageParamsSchema,
    parameters: { message_id: MESSAGES_MESSAGE_ID_PARAMETER },
    tag: "Agents",
    summary: "Send a DM message's unconfirmed Slack mirror again",
    description:
      "Sends the Slack mirror of the caller's own web message again when its `mirror` is `unconfirmed` (it may or may not be in Slack): the message stays the one it is, and its `mirror` is `pending` again. Nothing sends it again on its own. Its `mirror` not `unconfirmed` (Slack has it, or a send is on its way) answers 409 `REVISION_CONFLICT` with `details.reason_code` `not_unconfirmed` and sends nothing. A message that is not the caller's own in their DM with the agent answers 404, and no DM is made. Judged as writing to the DM: one who may no longer use the agent is refused. A signed-in person only; API keys are refused.",
    auth: "session",
    success: {
      status: 202,
      schema: resendDmMirrorResponseSchema,
      description: "A new mirror is on its way.",
      example: { mirror: "pending" },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "Here the message's `mirror` is not `unconfirmed` (`details.reason_code: not_unconfirmed`).",
    },
    idempotent: false,
  },
  moveDmMessage: {
    method: "post",
    path: "/v1/agents/{id}/dm/messages/{message_id}/move",
    params: dmMessageParamsSchema,
    parameters: { message_id: MESSAGES_MESSAGE_ID_PARAMETER },
    tag: "Agents",
    summary: "Move a message of the caller's DM between its threads",
    description:
      "Moves one of the caller's own messages of GET /v1/agents/{id}/dm/talk out of the thread it is in (`from_topic_id`; null for one answered in the DM) and to where `to` says: another `thread` of the DM, a `new_thread`, or back to the `talk`. The thread it goes to gets the message in the caller's words, a web or a Slack one alike, as a new turn of its work; a new thread is a session of the caller's alone. In the thread it leaves, a turn that has not started is cancelled. One that has is stopped, and that thread's agent is asked, in the caller's language, to undo what it did for the message or to say what is left: the thread's `from_talk` in GET /v1/agents/{id}/dm/threads then says `moved` and names that turn as `undo_turn_id`. Back to the talk, nothing answers the message again. The answer names the thread it is in now, null for the talk. Asked again after it was done, it moves nothing: a message already where `to` says answers the same, and one that has left `from_topic_id` otherwise answers 409. A message that is not the caller's own in their DM with the agent, one written inside a thread, and a thread with no work the caller may see answer 404. Judged as writing to the DM and to the thread's session. A signed-in person only; API keys are refused.",
    auth: "session",
    body: moveDmMessageRequestSchema,
    requestExample: {
      from_topic_id: "019a0000-0000-7000-8000-0000000000d3",
      to: {
        kind: "thread",
        topic_id: "019a0000-0000-7000-8000-0000000000d2",
      },
    },
    success: {
      status: 200,
      schema: moveDmMessageResponseSchema,
      description: "The message is there now.",
      example: { topic_id: "019a0000-0000-7000-8000-0000000000d2" },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["AGENT_NOT_RUNNABLE", "REVISION_CONFLICT"] },
    errorNotes: {
      AGENT_NOT_RUNNABLE:
        "Here `details.reason_code` is `dm_off` (the agent's one-to-one conversations are off), `agent_budget_zero` (its monthly budget is 0; a message may still go back to the talk) or `no_active_settings` (it has no settings in use). Nothing is moved.",
      REVISION_CONFLICT:
        "Here `details.reason_code` is `message_moved` (the message is no longer where `from_topic_id` says: read the talk again), `message_not_settled` (the agent is still working out where it goes) or `message_unreadable` (its text could not be read, from Slack for one written there).",
    },
    idempotent: false,
  },
  startDmTaskDraft: {
    method: "post",
    path: "/v1/agents/{id}/dm/task-drafts/{turn_id}/start",
    params: dmTaskDraftParamsSchema,
    tag: "Agents",
    summary: "Start the task a DM message's draft says",
    description:
      "Starts the work of the caller's own DM message whose turn's `task_draft` is `open`: a session opens in the DM and is given `text`, letter for letter, as what the person asked. `text` is the draft as it was shown or the caller's own edit of it. `draft` is the draft as it was shown: another one answers 409 and starts nothing. The session opens shortly after this answer; GET /v1/agents/{id}/dm/topics/{topic_id} shows it, or why there is none. The same `text` again answers 202 and starts nothing more. A turn that has no draft, or is not of the caller's own DM with this agent, answers 404 alike. A signed-in person only; API keys are refused.",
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
        "Here the draft is not the one shown, or can no longer be started (`details.reason_code: task_draft_changed`): read the topic again.",
      NOT_FOUND: "The caller's DM with the agent has no such draft.",
    },
    idempotent: false,
  },
});
