import {
  listAnswerablePendingRequestsResponseSchema,
  listPendingRequestsResponseSchema,
  postSessionAnswerInputSchema,
  postSessionAnswerResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import { ACCEPTED_RECEIPT, CONFLICTS, EXAMPLE_USER_ID } from "../shared.ts";

export const pendingApi = defineApi({
  listAnswerablePendingRequests: {
    method: "get",
    path: "/v1/pending-requests",
    tag: "Pending requests",
    summary: "Open requests you may answer",
    description:
      "Lists the open permission and question requests of your workspace that you may answer, oldest first, each with its session's id and title. Who may answer depends on where the session was asked: in a public channel, the console or the API, the person who asked for the turn (for a key's turn, the person who made the key), the agent's managers, the people in its managing team and additional teams, and the workspace's owners; in a private channel, those of them who are members of the channel now; in a direct message, only the person who asked. The session need not be shared with you: the list shows its title and the request, nothing else of it. Answer with `POST /v1/sessions/{id}/answers`. `stopped_waits` lists waits you asked for that will not go on by themselves, longest stopped first and at most 100. Its `reason` says why: `same_failure` (woken turns failed the same way three times), `budget` (the agent's monthly budget ran short), `expired` (the end date passed), `asker_gone` (you may no longer use the agent or the session) or `needs_person` (what it waited for happened, and it goes on once you write in the session). For `same_failure`, `held_cause` is there when the turns were refused the model: `budget` (the agent's monthly budget), `session_limit`, `unknown_price`, `limits` (more than one of them) or `mixed` (some were refused and some failed). Only waits of sessions with no Slack thread are listed, because a thread is told there. A wait leaves the list once you mark it with POST /v1/waits/{wait_id}/seen, once it goes on or is turned off, or once the session waits on the same pull request again after it ended. `session_endings` lists the sessions cut off while they were doing work you had asked for (`asked_as` `requester`), or that an agent you administer was doing on its own or for a person who is no longer a member (`agent_manager`), or was doing so for an agent with no manager when you administer the workspace (`owner`), whose result nobody could confirm. `cause` says what cut it off: `closed` (a person ended the session; GET /v1/sessions/{id} names the work in `unconfirmed_work`), `wait_expired` (a request its turn waited on expired with no answer; the session is still open), `cut_off` (its turn was cut off midway; the session is still open, and goes on from its last save once you write in it), `handed_cut_off` (the same, of work another agent handed the session, which you do not write in), `saves_failing` (nothing was cut off yet: the open session cannot be saved, and its unsaved work is given up if that goes on; `work_kinds` is empty, and `pushable` is false where a push to GitHub cannot keep the work, because the session has no repository or the work is too large) or `handed_unconfirmed` (nothing had been heard for 15 minutes from the run of work another agent handed the session, and whether it finished is not confirmed yet; the work has not failed, `work_kinds` is empty, and it leaves the list once that is confirmed). Only those Slack could not tell you of are listed, and one told to you as a manager of the agent or of the workspace only while you still are one. `ended_at` is when the session was first asked to end or the turn ended, and `session` is null for one you cannot see now: unless you asked for the work, you then get the kinds of the work in `work_kinds`, which is empty otherwise, and `session_id` is null. `late_work` is there once some of the work was confirmed after you were told that it was not, in a session you can see: `came_out` says what it was (`comment`, `merge` or `workflow_run`, which says only whether the run was started) and its `result`, and `left` whether any is still unconfirmed. `agent_name` is null for an agent you are not told of by name. One leaves the list once you mark it with POST /v1/session-endings/{id}/seen. `account_notices` lists what Slack asked you about an account of an MCP server that work of yours stopped for: `need` is `choose` (whether to use your own account there), `connect` (there is none to use) or `reconnect` (its connection ended). `account` says whose you can connect, and is null when someone else has to. `answers` names what POST /v1/account-asks/{id}/answer takes, and is empty for one that goes once the account is there. One to connect leaves the list a day after it was asked (`expires_at`); one to choose stays until you answer. These three fields are absent from a server older than them. The call changes nothing.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: listAnswerablePendingRequestsResponseSchema,
      description: "The requests you may answer now; empty when none.",
      example: {
        items: [
          {
            session_id: "019a0000-0000-7000-8000-00000000e0a1",
            session_title: "Release notes for 2.4",
            agent_name: "release-notes",
            request: {
              request_id: "req_7f3a",
              turn_id: "2",
              attempt_id: "att_01",
              created_at: "2026-10-11T08:14:30Z",
              expires_at: "2026-10-12T08:14:30Z",
              state: "waiting",
              park_at: "2026-10-11T08:44:30Z",
              group: "2",
              answerable: true,
              kind: "permission",
              tool: "Bash",
              input: { command: "npm test", description: "Run the tests" },
            },
          },
        ],
        more: false,
      },
    },
    errors: [401, 503],
  },
  listPendingRequests: {
    method: "get",
    path: "/v1/sessions/{id}/pending-requests",
    params: sessionIdParamsSchema,
    tag: "Pending requests",
    summary: "Open permission and question requests",
    description:
      "Lists the permission and question requests the session waits on that a client can still answer, oldest first: open, unexpired, and either raised by the worker attempt that holds the running turn (`state: waiting`) or parked (`state: parked`). A request nobody answers by `park_at` has its turn parked: the platform stops the turn with its checkpoint and pauses the session, and the request stays answerable until `expires_at` whatever happened to the worker that asked. Requests of one `group` resume their turn together. A `permission` item names the `tool` and its `input`; a `question` item carries the questions and their option ids. Answer before `expires_at` with `POST /v1/sessions/{id}/answers`. New requests also arrive as `question` events on the event stream. It changes nothing.",
    scope: "read",
    success: {
      status: 200,
      schema: listPendingRequestsResponseSchema,
      description: "Every request that can be answered now; empty when none.",
      example: {
        items: [
          {
            request_id: "req_7f3a",
            turn_id: "2",
            attempt_id: "att_01",
            created_at: "2026-10-11T08:14:30Z",
            expires_at: "2026-10-12T08:14:30Z",
            state: "waiting",
            park_at: "2026-10-11T08:44:30Z",
            group: "2",
            kind: "permission",
            tool: "Bash",
            input: { command: "npm test", description: "Run the tests" },
          },
        ],
        answerable: true,
      },
    },
    errors: [401, 404, 503],
  },
  answerPendingRequest: {
    method: "post",
    path: "/v1/sessions/{id}/answers",
    params: sessionIdParamsSchema,
    tag: "Pending requests",
    summary: "Answer a pending permission or question request",
    description:
      "Answers one pending request by `request_id`: a permission with `action` `allow` or `deny` (a denial may carry a `reason`, kept for the record; an `allow` takes none), a question with one answer per question, by option ids or free text where the question allows it.\n\nA denial stops the turn as an interrupt does (`terminal_reason: request_denied`) and cancels the turn's other open requests (`closed_reason: beside_denied`): its receipt is `succeeded` at once, and the session rests until a person sends a message, which goes on with what was refused told to the model. A message a person sent before the denial does so at once (`resumed: true` when the session was paused). Input no person sent starts no turn of its own, whether it came before the denial or after: its turn ends `cancelled` (`terminal_reason: taken_along`) and its receipt `failed`, and its text goes to the agent as material with the person's message. A message sent with a service key is such input: what a person denied, no key takes on, whichever key it is; the person writes in the console, in Slack or with their personal key. Allowing another request goes on with what was allowed alone, and the session rests again after it. The denied turn never runs again by itself. A routine's runs are not held, and end no rest.\n\nAny other answer is stored and the request closes at once: the pending list drops it and a `status` event ends the wait. The worker then hands the answer to the engine, and the receipt settles when it reports: `succeeded` once delivered, `failed` if the request expired (`REQUEST_EXPIRED`) or was cancelled (`REQUEST_STALE`, with why in its message: an interrupt, a park, a shutdown, the worker refusing the answer, or the engine having closed the request already) first, `unknown` if the execution ended before it reported or the engine no longer knew the request, so it may or may not have acted on the answer.\n\nA parked request (`state: parked`) is answered the same way, whichever worker asked. The answer is kept until every request of its `group` is answered or expired; the one that closes the group resumes the session (`resumed: true`), and the receipt settles once the turn that resumes it has the answer. `waiting_for` counts the group's requests still open. A parked request that expired unanswered while its session stays paused on it (`expired: true` in the list) still takes an answer: a denial leaves the session at rest as above, any other carries the turn on with the session's other expired requests declined; once the session is resumed, written to or paused by a person instead, it answers `REQUEST_EXPIRED`. While a person's pause, or any other but its park, holds the session, a request takes no answer: 409 `SESSION_PAUSED`, and nothing changes; it stays listed with `answerable: false` and takes one again once the session is resumed. A request an emergency stop of its agent cancelled takes no answer, the agent turned on again or not: 409 `REQUEST_EXPIRED` with `reason_code: agent_emergency_stopped`, and nothing changes; one an emergency stop of its workspace cancelled answers the same with `reason_code: workspace_emergency_stopped`, and one a change of its agent's managing team cancelled with `reason_code: managing_team_changed`.\n\nSeeing a session is not answering for it. Who answers depends on where the request's turn was asked: in a public channel, the console or the API, the person who asked for the turn (for a key's turn, the person who made the key), its agent's managers, the people in that agent's managing team and additional teams, and the workspace's owners; in a private channel, those of them who are members of the channel now; in a direct message, only the person who asked. An agent's manager answers even where the session is not shared with them. Someone in one of the agent's teams who may only view the session (`view_only`) gets 403 (`reason_code: share_view_only`), unless they asked for the turn, manage the agent or own the workspace. Only a signed-in person answers: an API key gets 403 (`reason_code: web_session_required`) before the body is read, and the request stays open for a person who may answer it. Anyone else the session is visible to gets 403 (`reason_code: role`) and the request stays open; anyone it is not visible to, 404.",
    scope: "approve",
    auth: "session",
    body: named("PostSessionAnswerRequest", postSessionAnswerInputSchema),
    requestExample: {
      request_id: "req_7f3a",
      kind: "permission",
      action: "allow",
    },
    success: {
      status: 202,
      schema: postSessionAnswerResponseSchema,
      description:
        "The answer is stored; the receipt tracks its delivery, and `approval` records who answered and the decision that let them.",
      example: {
        ...ACCEPTED_RECEIPT,
        approval: {
          answered_by: {
            principal: { kind: "user", id: EXAMPLE_USER_ID },
            actor_user_id: EXAMPLE_USER_ID,
            agent_id: null,
          },
          surface: "web",
          decision_id: "5b9e2d7a-1c4f-4a83-b6e0-8d3f7a2c1e94",
        },
      },
    },
    errors: [...CONFLICTS, 413, 503],
    errorCodes: {
      409: [
        "IDEMPOTENCY_CONFLICT",
        "REQUEST_EXPIRED",
        "REQUEST_STALE",
        "SESSION_PAUSED",
        "RECOVERY_REQUIRED",
        "CHECKPOINT_UNAVAILABLE",
        "SOURCE_DELETED",
      ],
    },
    errorNotes: {
      FORBIDDEN:
        "With `reason_code: code_channel_only` where the work went from a private channel to a Slack code channel: it is answered by those who are in both now, and the caller is not known to be in the code channel. Work from a public channel asks this of guests and people from another organization alone.",
      SOURCE_DELETED:
        "A Slack message among the sources of one of the session's turns was deleted and its last turn has ended: the answer is not kept. While the turn still runs, its own question takes the answer.",
      RECOVERY_REQUIRED:
        "A parked request whose session has a turn with an unknown outcome: the answer is not kept, since the turn could not resume.",
      CHECKPOINT_UNAVAILABLE:
        "A parked request whose session has no checkpoint to resume from: the answer is not kept.",
      BACKEND_UNAVAILABLE:
        "Also for a parked request while the session's workspace is being reclaimed: the answer is not kept, and the same request goes through once the reclaim settles; `Retry-After` is 10.",
      BAD_REQUEST:
        "Also when the answer does not fit the pending request (its kind, question or option ids); `message` says how.",
      NOT_FOUND: "Also when `request_id` names no request of the session.",
      REQUEST_STALE:
        "The attempt that asked is no longer the session's live attempt: it ended, lost its lease, or the turn moved on. A parked request can be answered whatever happened to the attempt that asked.",
    },
  },
});
