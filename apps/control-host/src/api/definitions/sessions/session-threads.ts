import {
  continueSessionRequestSchema,
  continueSessionResponseSchema,
  readSessionConversationResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import {
  EXAMPLE_AGENT_ID,
  EXAMPLE_RECEIPT_ID,
  EXAMPLE_SESSION_ID,
  EXAMPLE_TEAM_ID,
} from "../shared.ts";

export const sessionThreadsApi = defineApi({
  readSessionConversation: {
    method: "get",
    path: "/v1/sessions/{id}/conversation",
    params: sessionIdParamsSchema,
    tag: "Sessions",
    summary: "The conversation a session is a thread of",
    description:
      "Says which conversation the session is a thread of: a team's talk with an agent, the caller's own DM or a Slack channel, whether the session was asked for there, came of a routine or a proposal, or was handed over by another agent. Also the threads next to it, the ended one it goes on from and the newest that goes on from it, and whether `POST /v1/sessions/{id}/continue` could go on from it. Whoever can read the session reads it. For a conversation the caller may not see now, the answer is that of a session no conversation asked for, and a thread the caller may not see is left out. A signed-in person only; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: readSessionConversationResponseSchema,
      description: "Where the session belongs, as the caller sees it now.",
      example: {
        conversation: {
          id: "019a0000-0000-7000-8000-0000000000b1",
          kind: "team",
          agent_id: EXAMPLE_AGENT_ID,
          topic_id: "019a0000-0000-7000-8000-0000000000d2",
          team: { id: EXAMPLE_TEAM_ID, name: "Support" },
          channel: null,
        },
        continues: null,
        continued_by: null,
        going_on: { refused: null, giver_session_id: null, not_carried: null },
      },
    },
    errors: [401, 403, 404, 503],
  },
  continueSession: {
    method: "post",
    path: "/v1/sessions/{id}/continue",
    params: sessionIdParamsSchema,
    timeZone: true,
    tag: "Sessions",
    summary: "Say more in a thread, whether or not its work ended",
    description:
      "Queues `message` in the session while it takes messages. Once its work ended, the message goes to the thread that goes on from it in the same conversation: the newest one the caller sees, which may itself have ended and be gone on from, or a new session started with it. `session_id` names the session that took it. The new session is judged by what the caller may do now: nothing that was allowed in the ended one comes along, nor do its files, tool calls, model or repositories. It takes along what people wrote and the agent answered, unless people who cannot read that would see it there; `not_carried` then says so. Two people who go on from one thread at once write in the same new one. The `Idempotency-Key` covers the whole request, so sent again it answers the session that took the message before. `GET /v1/sessions/{id}/conversation` says beforehand what stands against it. A signed-in person only; API keys are refused before the body is read.",
    auth: "session",
    body: continueSessionRequestSchema,
    requestExample: { message: "Now do the same for the second report." },
    success: {
      status: 201,
      schema: continueSessionResponseSchema,
      description: "The message is stored as a turn of `session_id`.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        turn_id: "1",
        receipt_id: EXAMPLE_RECEIPT_ID,
        created: true,
        not_carried: null,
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
        "`details.reason_code` says why: `no_conversation` (the session is no thread of a conversation the caller may write in), `slack_thread` (it is a thread of a Slack channel, where more is said in Slack), `preview` (a preview session), `talk_closed` (the conversation takes no new work from the caller now), `agent_private` (the caller cannot use the agent), `agent_deleted`, `terminated` or `requester_inactive`.",
      SOURCE_DELETED:
        "The Slack message the session began from was deleted. Words that rest on another deleted message do not refuse it: they are left out of the new thread.",
      UNSUPPORTED_CAPABILITY:
        "Another agent handed the session its work (`handed_work`; `details.giver_session_id` names that agent's session when it was handed over in one), or the agent's settings cannot run a new session, as for `POST /v1/sessions`.",
    },
  },
});
