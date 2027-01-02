import {
  countSessionsQuerySchema,
  countSessionsResponseSchema,
  createSessionRequestSchema,
  createSessionResponseSchema,
  getSessionResponseSchema,
  getTurnResponseSchema,
  listSessionsQuerySchema,
  listSessionsResponseSchema,
  listTurnsQuerySchema,
  listTurnsResponseSchema,
  postSessionMessageRequestSchema,
  postSessionMessageResponseSchema,
  recoveryDecisionRequestSchema,
  recoveryDecisionResponseSchema,
  resumeSessionRequestSchema,
  resumeSessionResponseSchema,
  sessionIdParamsSchema,
  turnIdParamsSchema,
  updateSessionRequestSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import {
  ACCEPTED_RECEIPT,
  CONFLICTS,
  EXAMPLE_RECEIPT_ID,
  EXAMPLE_SESSION_ID,
  EXAMPLE_USER_ID,
  RESERVED_HERE,
} from "../shared.ts";

const EXAMPLE_SESSION_SUMMARY = {
  id: EXAMPLE_SESSION_ID,
  title: "Fix the flaky checkout test",
  routine_source: null,
  agent: {
    id: "8f6c1d2e-4b3a-4c5d-9e8f-7a6b5c4d3e2f",
    name: "Checkout fixer",
    settings_label: "2026-10-11_17:00:00",
    settings_is_active: true,
    settings_unapplied_reason: null,
    archived: false,
    character: { kind: "whale", color: "blue" },
  },
  preview: false,
  agent_hidden: false,
  created_by: {
    user_id: "1b2c3d4e-5f60-4718-8a9b-0c1d2e3f4a5b",
    display_name: "Mina Park",
  },
  channel: "web",
  slack_permalink: null,
  slack_channel: null,
  revision: 7,
  admission_state: "active",
  status: "running",
  runtime: {
    kind: "claude_agent_sdk",
    version: "0.2.1",
    connection_id: "anthropic-main",
    model: "claude-sonnet-5-6",
    permission_mode: "auto",
  },
  model: "claude-sonnet-5-6",
  repository_id: "sample-app",
  repository: {
    id: "sample-app",
    full_name: "acme/sample-app",
    branch: "main",
  },
  current_turn_id: "3",
  queued_turn_count: 1,
  last_event_at: "2026-10-11T08:15:42Z",
  created_at: "2026-10-11T08:00:00Z",
  updated_at: "2026-10-11T08:15:40Z",
};

const EXAMPLE_SESSION_DETAIL = {
  ...EXAMPLE_SESSION_SUMMARY,
  execution: {
    backend: "local_docker",
    state: "running",
    observed_at: "2026-10-11T08:15:38Z",
  },
  checkpoint_revision: 2,
  pending_request_count: 0,
  attention: null,
  durability: {
    last_transcript_persisted_at: "2026-10-11T08:15:41Z",
    checkpoint_committed_at: "2026-10-11T08:10:02Z",
    checkpoint_revision: 2,
    last_completed_turn_id: "2",
    last_checkpointed_turn_id: "2",
    checkpoint_pending_reason: null,
    checkpoint_fallback_revision: null,
    context_reset_turn_id: null,
  },
};

const EXAMPLE_TURN_SUMMARY = {
  turn_id: "1",
  session_id: EXAMPLE_SESSION_ID,
  status: "completed",
  message: "Add a health check endpoint and a test for it.",
  channel: "web",
  created_by: { user_id: EXAMPLE_USER_ID, display_name: "Mina Park" },
  slack_permalink: null,
  slack_channel: null,
  terminal_reason: null,
  error_code: null,
  checkpoint_revision: 2,
  created_at: "2026-10-11T08:00:00Z",
  started_at: "2026-10-11T08:00:05Z",
  ended_at: "2026-10-11T08:03:12Z",
};

export const sessionsApi = defineApi({
  createSession: {
    method: "post",
    path: "/v1/sessions",
    timeZone: true,
    tag: "Sessions",
    summary: "Durably accept a session and its first input",
    description:
      "Creates a session of an agent (`agent_id`) and queues `message` as turn `1`; the session starts on the agent's settings as they are now, the last saved. A preview sends `settings_id`, the saved settings it tries, instead of `agent_id`. A private agent (`GET /v1/agents/{id}/usage`) is used only by the people in its teams, the workspace's owners, its managers and the people in its managing team and additional teams; for anyone else its settings answer 404, the very answer of settings that do not exist, before the integrity and state refusals below and whatever else the caller lacks (a key without the scope, or bound to another agent, or a Slack channel past its ceiling, included). Whoever may use the agent starts it, inside it or not, and a personal key as its creator. The session runs the spec of the agent's active settings (their connection, runtime and the card's model); a preview alone runs the settings it names. The session's detail shows those settings in `agent` (`settings_label`, `settings_is_active`), and `GET /v1/workspace/sessions` in `agent_settings_id`. `repository_id` is optional; a repository named here is checked against the agent's GitHub settings list where those apply and against the workspace ceiling, else 403 GITHUB_REFUSED. A session created without one starts in an empty workspace, has no repository of its own (`POST /v1/sessions/{id}/pull-requests` must name an attached one with `repository_id`) and its detail's `repository_id` is null. The 201 means the input is stored, not that it ran: follow the turn with `GET /v1/sessions/{id}/turns/{turn_id}` or the event stream. `model` picks one of the models the settings' connection offers; omitted, the model of the settings' card runs. The session's detail reports it as `model`. A session waits in `queued` while no execution slot is free; it is never refused for that. A key bound to the agent may create it (it reads the agent's `id` from `GET /v1/usable-agents`). Omitted, an agent with GitHub settings starts without a repository and attaches what it needs, and an agent with none uses the settings' `repository_id`. Settings whose connection is disabled or gone, or whose model left the connection's list, answer 409 AGENT_SETTINGS_UNAVAILABLE; so do stored settings this build cannot read (ones a newer build stored) when they are the settings the session would run, with `details.reason_code` `settings_unreadable` and its `settings_id`. An agent that is paused or archived answers 409 AGENT_NOT_RUNNABLE with `details.reason_code` `agent_inactive`, and an agent with no active settings answers 404. An active agent no one administers (`without_manager`) is not refused for that. A retry of a session made earlier gets its first answer. The caller limits of the agent (`GET /v1/agents/{id}/caller-limits`) that reach the caller are merged (the workspace's, those of the teams the caller is in, and the Slack channel's) and fixed on the session as `caller_limit`; the first turn runs under the creator's limit, so a start is checked the way an input is: a repository outside the merged `repositories`, an MCP server outside `mcp_servers`, or a tool the settings load that `tools_deny` names answers 403 `FORBIDDEN` with `details` `{reason_code: caller_limited, dimension: repository | mcp_server | tool}` and no session. The write merges the limits again under lock, and its result wins over a rule changed since. The receipt settles with turn `1`: `succeeded` when it completes, parks to wait for a person's answers (`interrupted` with reason `input_wait_parked`; the turn that carries on is a turn of its own), gives its slot up (`interrupted` with reason `slot_yielded`; the turn that carries on is a turn of its own) goes on in a new turn after a long run (`interrupted` with reason `ran_long`; the turn that carries on is a turn of its own) or goes on in another worker because its own was told to stop (`interrupted` with reason `worker_drained`; the turn that carries on is a turn of its own. When the third turn in a row carried on this way is stopped again with no tool finished, no turn carries it on: the session waits for a person, its stream says `turn_drain_held`, and the receipt stays `succeeded`), `failed` when it fails, is otherwise interrupted, or is cancelled, `unknown` when its outcome is unknown. `succeeded` says the input was taken, not that the work is done: read the end from the session's state or its events (a stop that waits for a person is the `turn_drain_held` event).",
    scope: "write",
    body: createSessionRequestSchema,
    requestExample: {
      agent_id: "019a0000-0000-7000-8000-0000000000b1",
      repository_id: "sample-app",
      message: "Add a health check endpoint and a test for it.",
    },
    success: {
      status: 201,
      schema: createSessionResponseSchema,
      description:
        "The session and its first turn are stored; `receipt_id` tracks the acceptance.",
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
      ],
      413: ["PAYLOAD_TOO_LARGE", "STORAGE_LIMIT_EXCEEDED"],
    },
    errorNotes: {
      BAD_REQUEST:
        "A body its schema refuses, `agent_id` missing included, names each field at fault in `details.issues` (`RequestBodyInvalidDetails`).",
      GITHUB_REFUSED:
        "`repository_not_allowed`: the agent's GitHub settings cannot be read, they do not list `repository_id`, the workspace ceiling does not allow the session's repository (one named, or the agent settings' one when the agent has no GitHub settings), or one of `attached_repository_ids` is the session's own repository, not listed there, or outside the workspace ceiling, or the list was sent for an agent with no GitHub settings. No receipt is written: `details.receipt_id` is null.",
      UNSUPPORTED_CAPABILITY:
        "The settings' connection is disabled, its runtime is no longer shipped, its connection does not offer `model`, or `repository_id` is not in the catalog.",
    },
  },
  listSessions: {
    method: "get",
    path: "/v1/sessions",
    tag: "Sessions",
    summary: "List the owner's sessions, newest first",
    description:
      "Lists the sessions of the credential's owner that the caller can read, newest `created_at` first, closed ones included, `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. `state` keeps only sessions at that state, the one word the console shows; `status` keeps only sessions reporting that status, `needs_input` included; `relation` keeps the ones the caller started, was shared or administers the agent of; `q` searches titles and id prefixes, and finds the sessions of a pull request by its number (`42`, `#42`) or its address; `agent_id` keeps the sessions of one agent, on any of its settings. Every filter only narrows what the caller can read. It changes nothing. `state`, `status` and `admission_state` each accept one value or a comma-separated list. A session must match at least one value from each supplied filter.",
    scope: "read",
    query: listSessionsQuerySchema,
    success: {
      status: 200,
      schema: listSessionsResponseSchema,
      description: "One page of session summaries.",
      example: {
        items: [EXAMPLE_SESSION_SUMMARY],
        next_cursor: null,
      },
    },
    errors: [400, 401, 503],
  },
  countSessions: {
    method: "get",
    path: "/v1/sessions/counts",
    tag: "Sessions",
    summary: "Count the sessions a list would return, per status",
    description:
      "Counts, for each status, the sessions `GET /v1/sessions` would list with that `status` and the same `relation` and `q` when read to its last page; `total` is their sum. A session the caller cannot read is never counted. It changes nothing. `status` and `admission_state` accept the same single values and comma-separated lists as the list endpoint. `cost_usd` and `awaiting_me` also follow those filters. The `cut_off` count is already included in `idle`. `by=agent` also answers `agents`, the `running`, `needs_input` and `idle` sessions of each agent, which add up to the same counts. `by=state` also answers `states`, the same sessions counted by `state`, each under exactly one, so they add up to `total`. An agent that `GET /v1/sessions` does not name to the caller is never named here: its sessions stand in one row for all such agents. A server older than `by` ignores it and sends no `agents`.",
    scope: "read",
    auth: "session",
    query: countSessionsQuerySchema,
    success: {
      status: 200,
      schema: countSessionsResponseSchema,
      description: "The number of sessions per status.",
      example: {
        counts: {
          queued: 0,
          running: 2,
          needs_input: 1,
          idle: 5,
          failed: 1,
          stopped: 3,
          cut_off: 1,
        },
        total: 12,
      },
    },
    errors: [400, 401, 503],
  },
  getSession: {
    method: "get",
    path: "/v1/sessions/{id}",
    params: sessionIdParamsSchema,
    tag: "Sessions",
    summary: "Session detail with projection, execution and durability",
    description:
      "Reads one session: its `admission_state` (whether it takes input and controls: `active`, `pausing`, `paused`, `resuming`, `stopping`, `stopped`, `recovery_required`, `closing`, `closed`), its `status`, the current `revision`, the execution as last observed, the number of pending requests, `attention` (why the session is held or slowed, if it is) and checkpoint `durability`. Read `revision` here and send it as `expected_revision` to pause, resume, close, terminate or decide recovery. `status: needs_input` and `attention` are computed on each read; reading changes nothing.",
    scope: "read",
    success: {
      status: 200,
      schema: named("SessionDetail", getSessionResponseSchema),
      description: "The session as it stands now.",
      example: EXAMPLE_SESSION_DETAIL,
    },
    errors: [401, 404, 503],
  },
  updateSession: {
    method: "patch",
    path: "/v1/sessions/{id}",
    params: sessionIdParamsSchema,
    tag: "Sessions",
    summary: "Rename the session",
    description:
      "Sets `title`, in any admission state; the session's `revision` does not change and no receipt is written. Allowed to the session's creator, the workspace's owners, and the managers of its agent. Anyone else the session is visible to, through its share, gets 403; anyone it is not visible to, 404. A changed title is a `status` event on the stream carrying `title`; naming the title the session already has writes none. Answers with the session as `GET /v1/sessions/{id}` reads it.",
    scope: "write",
    auth: "session",
    body: updateSessionRequestSchema,
    requestExample: { title: "Fix the flaky checkout test" },
    success: {
      status: 200,
      schema: named("SessionDetail", getSessionResponseSchema),
      description: "The session with its new title.",
      example: EXAMPLE_SESSION_DETAIL,
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  appendSessionMessage: {
    method: "post",
    path: "/v1/sessions/{id}/messages",
    params: sessionIdParamsSchema,
    timeZone: true,
    tag: "Messages & turns",
    summary: "Enqueue the next input after the current turn",
    description:
      "Queues `message` as the session's next turn in the same engine conversation, after every turn already queued. An `active` session takes input, and so does one the platform paused to wait for a person's answer (`pausing` or `paused` with `pause_reason` `awaiting_input`): its turn stays queued while the session is paused and runs once the answer carries the work on, after the turn that carries the answer, so its `turn_id` may skip a number. Once every request the session is paused on expired unanswered, a person's input wakes it instead: the parked turn goes on first with them declined, then this input, and the response says `resumed: true`; input from a bot or a key waits for an answer or a resume. A session the platform paused for heavy token use (`pause_reason` `heavy_token_use`) takes input too: a person's input wakes it (`resumed: true`) unless its spend is past the session's cost or token limit, which the response says with `held_by: session_limit`; input from a bot or a key waits for a resume. The other admission states, a pause a person asked for included, answer the 409 codes below. The 202 means the input is stored under a new sequential `turn_id`, not that it ran: follow the turn with `GET /v1/sessions/{id}/turns/{turn_id}` or on the event stream. A session over its budget still queues input but runs no new turn (`attention.code: BUDGET_EXCEEDED`). The receipt settles with the turn: `succeeded` when it completes, parks to wait for a person's answers (`interrupted` with reason `input_wait_parked`; the turn that carries on is a turn of its own), gives its slot up (`interrupted` with reason `slot_yielded`; the turn that carries on is a turn of its own), goes on in a new turn after a long run (`interrupted` with reason `ran_long`; the turn that carries on is a turn of its own) or goes on in another worker because its own was told to stop (`interrupted` with reason `worker_drained`; the turn that carries on is a turn of its own. When the third turn in a row carried on this way is stopped again with no tool finished, no turn carries it on: the session waits for a person, its stream says `turn_drain_held`, and the receipt stays `succeeded`), `failed` when it fails, is otherwise interrupted, or is cancelled, `unknown` when its outcome is unknown. `succeeded` says the input was taken, not that the work is done: read the end from the session's state or its events (a stop that waits for a person is the `turn_drain_held` event). A caller who sees the session but may not use its private agent (`GET /v1/agents/{id}/usage`) is refused with 403 `FORBIDDEN`, `reason_code` `agent_private`, and no one to ask; a retry of an input taken before they lost the agent still gets its stored answer. A sender whose caller limits (`GET /v1/agents/{id}/caller-limits`) leave out something the session loads, after the limit the session was created under took its part away, is refused with 403 `FORBIDDEN`, `reason_code` `caller_limited` and `details.dimension` (`tool`, `mcp_server`, `repository` or `credential`); a rule change counts from the next input.",
    scope: "write",
    body: postSessionMessageRequestSchema,
    requestExample: { message: "Now add the endpoint to the README." },
    success: {
      status: 202,
      schema: postSessionMessageResponseSchema,
      description: "The input is stored as a queued turn.",
      example: {
        turn_id: "4",
        receipt_id: EXAMPLE_RECEIPT_ID,
        receipt_status: "accepted",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 422, 503],
    errorCodes: {
      403: ["FORBIDDEN"],
      409: [
        "IDEMPOTENCY_CONFLICT",
        "SESSION_PAUSED",
        "SESSION_RESUMING",
        "SESSION_STOPPED",
        "RECOVERY_REQUIRED",
        "SESSION_CLOSING",
        "SESSION_CLOSED",
        "CHECKPOINT_UNAVAILABLE",
        "SOURCE_DELETED",
        "AGENT_NOT_RUNNABLE",
      ],
      413: ["PAYLOAD_TOO_LARGE", "STORAGE_LIMIT_EXCEEDED"],
    },
    errorNotes: {
      AGENT_NOT_RUNNABLE:
        "Here `details.reason_code` is `agent_budget_zero`: the agent's monthly budget is 0. Nothing is queued; send the message again once a workspace owner sets a budget.",
      UNSUPPORTED_CAPABILITY:
        "A failed session that has no runtime spec pinned on its own model, which it needs to run again once specs are authoritative; nothing is queued.",
      CHECKPOINT_UNAVAILABLE:
        "A pending checkpoint problem holds new work, so a new turn could not be checkpointed; `message` names it.",
    },
  },
  listSessionTurns: {
    method: "get",
    path: "/v1/sessions/{id}/turns",
    params: sessionIdParamsSchema,
    tag: "Messages & turns",
    summary: "Queued and finished turns",
    description:
      "Lists the session's turns oldest first, in `turn_id` order: queued, running and finished, `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. Items are summaries; read one turn for its result, usage and attempts. It changes nothing.",
    scope: "read",
    query: named("ListTurnsQuery", listTurnsQuerySchema),
    success: {
      status: 200,
      schema: listTurnsResponseSchema,
      description: "One page of turn summaries.",
      example: {
        items: [
          EXAMPLE_TURN_SUMMARY,
          {
            ...EXAMPLE_TURN_SUMMARY,
            turn_id: "2",
            status: "running",
            message: "Now add the endpoint to the README.",
            checkpoint_revision: null,
            created_at: "2026-10-11T08:14:00Z",
            started_at: "2026-10-11T08:14:02Z",
            ended_at: null,
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 404, 503],
  },
  getSessionTurn: {
    method: "get",
    path: "/v1/sessions/{id}/turns/{turn_id}",
    params: turnIdParamsSchema,
    tag: "Messages & turns",
    summary: "Committed result of one turn",
    description:
      "Reads one turn: its status, terminal reason, the engine's committed `result` and `usage`, and the worker attempts that ran it. This is the durable answer to whether a turn finished: `completed`, `failed`, `interrupted`, `cancelled` and `outcome_unknown` are terminal. `completed` means the engine ended the turn normally, not that the requested work is done. `result` and `usage` are null until the turn ends, and their shape is the runtime's. It changes nothing.",
    scope: "read",
    success: {
      status: 200,
      schema: named("TurnDetail", getTurnResponseSchema),
      description: "The turn as it stands now.",
      example: {
        ...EXAMPLE_TURN_SUMMARY,
        result: {
          type: "result",
          subtype: "success",
          result: "Added GET /health and a test for it.",
        },
        usage: { input_tokens: 48210, output_tokens: 3120 },
        attempts: [
          {
            attempt_id: "att_01",
            state: "exited",
            lease_epoch: 1,
            execution_generation: 1,
            started_at: "2026-10-11T08:00:05Z",
            ended_at: "2026-10-11T08:03:12Z",
          },
        ],
      },
    },
    errors: [401, 404, 503],
    errorNotes: {
      NOT_FOUND: "Also when `turn_id` names no turn of the session.",
    },
  },
  continueSessionTurn: {
    method: "post",
    path: "/v1/sessions/{id}/turns/{turn_id}/continue",
    params: turnIdParamsSchema,
    timeZone: true,
    tag: "Messages & turns",
    summary: "Go on from a turn its worker's lost lease cut off",
    description:
      "Queues a new turn with the input of turn `turn_id`, which ended `failed` with `terminal_reason` `worker_ownership_lost`, `worker_gone`, `storage_unavailable`, `conversation_hidden` or `emergency_stopped` (refused with 403 while its channel is stopped); the next worker takes it from the session's last checkpoint. The caller is judged as for `POST /v1/sessions/{id}/messages`: the person who asked or anyone who may write to the session, and on a private channel's session only a current member. One lost turn is continued once, whoever asks and from wherever, the Slack notice's Continue button included: a second request answers the first request's turn and receipt, whatever its `Idempotency-Key`, unless that turn was cancelled before it ran (by an emergency stop, say), when the lost turn may be continued again. Once any later turn follows the lost one (a message sent since, or one that waited behind it), one cancelled before it ran aside, the request is refused with 409 `CONTROL_SUPERSEDED` and nothing is queued. A `worker_ownership_lost` or `worker_gone` turn that left no trace of reaching outside (no call let out to an allowed address, no accepted MCP tool call) is run again by the platform itself, up to 3 runs of its input in all, while whoever asked for it may still use the agent: that run is this continuation, so a request answers with its turn. One that had already given its last answer (`answer_not_saved` on the turn) is not run again by itself, and a request for it runs its input again from the start. Any other lost turn is not run again by itself. What it did after the last checkpoint is not undone, so check it.",
    scope: "write",
    success: {
      status: 202,
      schema: postSessionMessageResponseSchema,
      description: "The lost turn's input is stored as a queued turn.",
      example: {
        turn_id: "4",
        receipt_id: EXAMPLE_RECEIPT_ID,
        receipt_status: "accepted",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN"],
      409: [
        "CONTROL_SUPERSEDED",
        "REQUEST_STALE",
        "SESSION_PAUSED",
        "SESSION_RESUMING",
        "SESSION_STOPPED",
        "RECOVERY_REQUIRED",
        "SESSION_CLOSING",
        "SESSION_CLOSED",
        "CHECKPOINT_UNAVAILABLE",
        "SOURCE_DELETED",
      ],
      413: ["PAYLOAD_TOO_LARGE", "STORAGE_LIMIT_EXCEEDED"],
    },
    errorNotes: {
      REQUEST_STALE:
        "`details.reason_code` says why the turn's input is not run again: `source_edited`, its Slack message was edited since; `writer_unnamed`, asked for on the console, of a turn with no `created_by` that no member's routine opened. The turn's `continue_refused` says it before the call. Nothing is queued: send what is needed as a new message.",
      NOT_FOUND:
        "Also when `turn_id` names no turn of the session that its worker's lost lease ended.",
      CONTROL_SUPERSEDED:
        "A later turn of the session already follows the lost one; nothing is queued.",
    },
  },
  resumeSession: {
    method: "post",
    path: "/v1/sessions/{id}/resume",
    params: sessionIdParamsSchema,
    tag: "Session control",
    summary: "Restore from the last committed checkpoint or cancel a pause",
    description:
      "Brings a `stopped` or `paused` session back to `active`, or cancels a pause that is still draining. The receipt result is `{resulting_admission_state, checkpoint_revision, queued_turn_count}`.\n\n- **From `stopped`:** the session is `active` at once, the next worker restores the last committed checkpoint, queued input is dispatched, and the receipt is `succeeded` in the response.\n- **From `paused`:** the session goes `resuming` and a new worker restores the pause's checkpoint. The receipt stays `accepted` until that worker reports ready; then the session is `active` and the receipt `succeeded`. If the restore keeps failing, the receipt fails and the session goes `recovery_required`. A session paused over requests nobody answered starts no worker yet: it stays `paused` with `pause_reason` `awaiting_input`, the receipt is `succeeded` in the response with `resulting_admission_state` `paused`, and the requests take their answers, the last of which resumes it.\n- **From `pausing`, before the stop is committed:** the pause is cancelled (its receipt fails), the session is `active` again, and this receipt is `succeeded`. Once the stop is committed the answer is `409 PAUSE_COMMITTING`.\n\nEach change is a `status` event with `admission_state` on the stream.",
    scope: "control",
    body: resumeSessionRequestSchema,
    requestExample: { expected_revision: 8 },
    success: {
      status: 202,
      schema: resumeSessionResponseSchema,
      description:
        "The resume is stored: `accepted` while a worker restores a paused session, `succeeded` when it took effect in the request.",
      example: ACCEPTED_RECEIPT,
    },
    // 422: a legacy pod binding.
    errors: [...CONFLICTS, 413, 422, 503],
    errorCodes: {
      409: [
        "IDEMPOTENCY_CONFLICT",
        "REVISION_CONFLICT",
        "REQUEST_STALE",
        "SESSION_RESUMING",
        "SESSION_CLOSING",
        "SESSION_CLOSED",
        "RECOVERY_REQUIRED",
        "CHECKPOINT_UNAVAILABLE",
        "PAUSE_COMMITTING",
        "PENDING_REQUESTS_OPEN",
        "SOURCE_DELETED",
        "AGENT_NOT_RUNNABLE",
      ],
    },
    errorNotes: {
      AGENT_NOT_RUNNABLE:
        "Here `details.reason_code` is `agent_budget_zero`: the agent's monthly budget is 0. The session stays as it is; resume it once a workspace owner sets a budget.",
      SOURCE_DELETED:
        "A Slack message among the sources of one of the session's turns was deleted. The session cannot resume; close it.",
      PENDING_REQUESTS_OPEN:
        "The session is paused for a request alone (`pause_reason` `awaiting_input`) that is neither answered nor expired: answer it, or wait for its `expires_at`. Its answer then resumes the session.",
      FORBIDDEN:
        "Also when an operator revoked the session's execution authority, and when an owner terminated the session (`details.reason_code` `terminated`; its `termination` says when and why): start a new session instead.",
      RECOVERY_REQUIRED:
        "The session is stopping or needs recovery, or a turn's outcome is unknown.",
      REQUEST_STALE: "The session is already active.",
      CHECKPOINT_UNAVAILABLE:
        "The stopped or paused session has no restore point it can resume from.",
      UNSUPPORTED_CAPABILITY:
        "The session runs on a legacy pod binding, or has no runtime spec pinned on its own model, which a session needs to run once specs are authoritative.",
      BACKEND_UNAVAILABLE:
        "Also while the stopped or paused session's workspace is being reclaimed; `Retry-After` is 10.",
    },
  },
  decideSessionRecovery: {
    method: "post",
    path: "/v1/sessions/{id}/recovery-decisions",
    params: sessionIdParamsSchema,
    tag: "Recovery",
    summary:
      "Operator decision for an unknown outcome or a context no checkpoint covers",
    description:
      "Records an operator's decision where the platform will not guess: a turn whose outcome is unknown, or context no checkpoint covers. Nothing the execution did outside is reverted.\n\n- `abandon`: the `outcome_unknown` turn `target_turn_id` becomes `cancelled` and its input receipt fails; the session is `stopped`.\n- `confirm_completed`: with `evidence_ref`, the turn becomes `completed` and its input receipt succeeds; it needs a committed checkpoint that reaches the turn. The session is `stopped`.\n- `close`: ends the session for good.\n- `start_fresh`: continues on a new engine session that does not remember the turns before; the checkpoints so far are retired and queued input runs. On a session with no committed checkpoint (a worker that died during the first turn, say), a turn whose outcome is unknown does not have to be settled first: it ends `cancelled` with `terminal_reason` `operator_start_fresh`, its input receipt fails with `CONTROL_SUPERSEDED`, and it is not run again: send the request as a new message. `target_turn_id`, when sent, must name that turn. `start_fresh_available` on `GET /v1/sessions/{id}` says whether this decision would be taken now.\n- `retry_restore`: restores the same checkpoint again, on a session that failed restores or a failed resume stopped, after what made them fail is fixed; queued input runs.\n\nThe decision takes effect in the request: the receipt is `succeeded` in the response, with result `{resulting_admission_state, checkpoint_revision, resumable}`. After `abandon` or `confirm_completed`, resume the session; `resumable: false` means a resume would answer `CHECKPOINT_UNAVAILABLE`. The decision is also recorded as a `system` event on the stream.\n\n`abandon` and `start_fresh` are also open to whoever may control the session: `sessions:write` on a session whose detail says `controllable`, which writing to it does not take. A private channel's session is controlled only while the credential's person is a member of the channel. `confirm_completed`, `close` and `retry_restore` need `sessions:recover`.",
    scope: "recover",
    // abandon and start_fresh also take sessions:write, which only the body
    // says: the policy judges the scope there.
    scopeCheckedBy: "service",
    body: recoveryDecisionRequestSchema,
    requestExample: {
      decision: "abandon",
      expected_revision: 9,
      target_turn_id: "3",
      reason: "The call had no external effect.",
    },
    success: {
      status: 202,
      schema: named("RecoveryDecisionResponse", recoveryDecisionResponseSchema),
      description: "The decision is applied; the receipt is `succeeded`.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID, receipt_status: "succeeded" },
    },
    // 422: a legacy pod binding, as for terminate.
    errors: [...CONFLICTS, 413, 422, 503],
    errorNotes: {
      SOURCE_DELETED:
        "`start_fresh` or `retry_restore` on a session stopped because a source of one of its turns was deleted in Slack; `close` is the decision left.",
      FORBIDDEN:
        "The credential holds neither `sessions:recover` nor, for `abandon` and `start_fresh`, `sessions:write`. Also when an operator revoked the session's execution authority, and `start_fresh` on a session an owner terminated (`details.reason_code` `terminated`).",
      NOT_FOUND: "Also when `target_turn_id` names no turn of the session.",
      REQUEST_STALE:
        "The decision does not apply to the session now: `close` or `start_fresh` on a session not awaiting recovery, `confirm_completed`, `abandon` or `start_fresh` with a `target_turn_id` naming a turn whose outcome is not unknown, or `retry_restore` on a session neither failed restores nor a failed resume stopped.",
      RECOVERY_REQUIRED:
        "The execution is not yet confirmed gone, or `start_fresh` while a turn's outcome is still unknown on a session with a committed checkpoint.",
      CHECKPOINT_UNAVAILABLE:
        "`confirm_completed` with no committed checkpoint that reaches the target turn.",
      SESSION_PAUSED: `${RESERVED_HERE} A decision that does not apply to the session answers \`REQUEST_STALE\`.`,
      SESSION_RESUMING: `${RESERVED_HERE} A decision that does not apply to the session answers \`REQUEST_STALE\`.`,
      SESSION_STOPPED: `${RESERVED_HERE} A decision that does not apply to the session answers \`REQUEST_STALE\`.`,
      UNSUPPORTED_CAPABILITY:
        "The session runs on a legacy pod binding, or has no runtime spec pinned on its own model, which a session needs to run once specs are authoritative.",
      BACKEND_UNAVAILABLE:
        "Also while the stopped session's workspace is being reclaimed; `Retry-After` is 10.",
    },
    errorCodes: {
      409: [
        "IDEMPOTENCY_CONFLICT",
        "REVISION_CONFLICT",
        "REQUEST_STALE",
        "SESSION_PAUSED",
        "SESSION_RESUMING",
        "SESSION_STOPPED",
        "RECOVERY_REQUIRED",
        "SESSION_CLOSED",
        "CHECKPOINT_UNAVAILABLE",
        "SOURCE_DELETED",
      ],
    },
  },
});
