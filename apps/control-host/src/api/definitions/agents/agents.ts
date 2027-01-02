import {
  activateAgentRequestSchema,
  activateAgentResponseSchema,
  agentDetailSchema,
  agentIdParamsSchema,
  countAgentsResponseSchema,
  createAgentReleaseRequestSchema,
  createAgentReleaseResponseSchema,
  createAgentRequestSchema,
  deleteAgentResponseSchema,
  listAgentsQuerySchema,
  listAgentsResponseSchema,
  listConnectionOptionsResponseSchema,
  listUsableAgentsQuerySchema,
  listUsableAgentsResponseSchema,
  saveAgentResponseSchema,
  updateAgentRequestSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import {
  EXAMPLE_AGENT,
  EXAMPLE_AGENT_ID,
  EXAMPLE_RECEIPT_ID,
} from "../shared.ts";

export const agentsApi = defineApi({
  listAgents: {
    method: "get",
    path: "/v1/agents",
    parameters: {
      include: "`summary` adds to each agent what its card shows.",
    },
    tag: "Agents",
    summary: "The workspace's agents",
    description:
      "Lists the workspace's agents newest `created_at` first (ties by `id`, descending), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400; a cursor only positions the read, so one from another workspace shows nothing of it. A member lists only the agents they are inside (owners every agent, anyone else the agents they administer or whose managing team or additional team they are in), and of those not a private agent they may not use, as if it did not exist (the same rule as `GET /v1/usable-agents` and a session start), each agent's row being its information (name, slug, description, managing team id and name, status, active settings id) and its `activation`. `status` is the record's state, as before (a draft never switched on is `active` too), and does not say whether the agent is switched on: `activation` does, `active` for the agents `GET /v1/agents/counts` counts in `active` and `draft` for those it counts in `draft`. `include=summary` adds to each item a `summary` of what a card shows (the version people talk to, its connection, managers, and how many of the agent's sessions the caller can see are `needs_input` and `running`, as `GET /v1/sessions` shows them, and `pending_channel_count`: how many of its private channels wait for approval while its Slack app is installed, counted only for a caller who may approve them and 0 for anyone else, `session_count`: all of the agent's sessions the caller can see, `connection_counts`: its Slack channels in use and the repositories its GitHub settings name while the switch is on, and `routine_count`: its routines not deleted), read for the whole page at once, only on the agents whose settings the caller reads (`GET /v1/agents/{id}`); the other items come without it. Without `include` the items are as before. `q` keeps the agents whose name or slug contains it, ignoring case, `ids` the agents named (at most 100; an id of no agent in the workspace is left out), `without_manager=true` the agents no one live administers now (`without_manager` true: no person named to it and no active team manager in its managing team or an additional team; workspace owners do not count), `awaiting_budget=true` the agents whose monthly budget is 0; each narrows the same order, so the cursor works as before. API keys are refused.",
    scope: "write",
    auth: "session",
    query: listAgentsQuerySchema,
    success: {
      status: 200,
      schema: listAgentsResponseSchema,
      description: "One page of agents.",
      example: {
        items: [{ ...EXAMPLE_AGENT, activation: "draft" }],
        next_cursor:
          "eyJjcmVhdGVkX2F0IjoiMjAyNi0xMC0xMSAwODowMDowMCswMCIsImlkIjoiOGQyYzRmMWEtNmIzZS00YTlkLWI3YzUtMmUxZjBhOWI4YzdkIn0",
      },
    },
    errors: [400, 401, 403, 503],
  },
  countAgents: {
    method: "get",
    path: "/v1/agents/counts",
    tag: "Agents",
    summary:
      "How many agents the workspace has, by state, and how many the caller administers",
    description:
      "`all` is how many agents GET /v1/agents lists read to the last page; `assigned` is how many of them the caller is named to or has through a team they are in now; `active` is how many are `active` with an `active_settings_id`, and `draft` how many are not `archived` and have none yet; `without_manager` how many no one live administers now, the rows `without_manager=true` lists; `awaiting_budget` how many have a monthly budget of 0, the rows `awaiting_budget=true` lists; `slack_installed` how many, archived ones aside, have their Slack app installed now, a hand-made app included. Answered for the same callers as the list, over the same agents: every member counts what the list shows them, so a private agent the caller may not use is in no count. API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: countAgentsResponseSchema,
      description: "The counts.",
      example: {
        counts: {
          all: 128,
          assigned: 3,
          active: 97,
          draft: 24,
          inactive: 7,
          without_manager: 1,
          awaiting_budget: 2,
          slack_installed: 12,
        },
      },
    },
    errors: [401, 403, 503],
  },
  createAgent: {
    method: "post",
    path: "/v1/agents",
    tag: "Agents",
    summary: "Create an agent and its first card version",
    description:
      "Without `connection_id` no settings are made or activated. With it the save makes the first settings on that connection and activates them, as `PATCH /v1/agents/{id}` does; the card's `model` must be one the connection offers (`GET /v1/connections`). The agent and its card are kept when the settings are refused: `settings_save.status` is then `failed` with the reason, and the agent's `draft` holds the request until a new save. The creator administers the agent. `monthly_budget_usd` sets its monthly budget with it: only a workspace owner may send it, and from anyone else the request is 403 and no agent is made. Left out, the budget is 0 and the agent runs for no one until an owner sets one (`PUT /v1/agents/{id}/budget-limit`). It starts with no memory of its own or of any other agent, and reads and writes memory unless `memory_access` says otherwise. `managing_team_id` is required (400 BAD_REQUEST with a `details.issues` entry at `managing_team_id` when absent): an owner names any live team (404 when there is none by that id), anyone else only a team they are in (403 FORBIDDEN, `details.reason_code` `team_not_allowed`). A slug already used in the workspace answers 409 ALREADY_EXISTS. A team with no active team manager answers 409 LAST_AGENT_MANAGER (`details.agent_ids` empty, `details.reason_code` `team_without_manager`): its managers would manage the agent, and there would be none. API keys are refused. The body is at most 320 KiB for a console session of a workspace owner, so `card.agents_md` can reach its 256 KiB, and the usual 64 KiB for a member's console session (413 beyond it). An API key gets 403 `web_session_required` whatever the size.",
    auth: "session",
    body: createAgentRequestSchema,
    success: { status: 201, schema: saveAgentResponseSchema },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS", "LAST_AGENT_MANAGER"] },
    idempotent: false,
  },
  getAgent: {
    method: "get",
    path: "/v1/agents/{id}",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "An agent with its versions, settings history and active settings",
    description:
      "The agent's settings: its card versions, settings history and active settings. `versions` and `settings_history` hold the newest 50, oldest first, and the older ones the active settings and the draft are on; `GET /v1/agents/{id}/versions` and `GET /v1/agents/{id}/settings-history` read the rest, from `versions_next_cursor` and `settings_history_next_cursor`. Read by the workspace's owners and by those inside the agent: its managers and the active people in its managing team and additional teams. A member outside it gets 404, the answer of an id of no agent in the workspace: the agent is hidden from them. A private agent the caller may not use is 404 too, with the body of an id of no agent, whatever the caller's other rights outside it. Stored settings this build cannot read (ones a newer build stored, which the insert-only table keeps) are left out of `settings_history` and named in `unreadable_settings` by their id and `reason_code` alone (`policy_pins_unreadable` or `row_unreadable`), never their values; while they are the active settings, `active_settings` is null and `agent.active_settings_id` still names it. `standard_runtime_available` is false where the installation prepared no gVisor runtime: a worker at the `standard` isolation level then runs in the default runtime, as one at `reduced` does. `people` names those who made `settings_history`. It changes nothing.",
    auth: "session",
    success: { status: 200, schema: agentDetailSchema },
    errors: [401, 403, 404, 503],
  },
  updateAgent: {
    method: "patch",
    path: "/v1/agents/{id}",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Rename or describe an agent, or save its card and connection",
    description:
      "`name`, `description` and `character` change the agent itself: no version is made, and `description: null` clears it. None of them reaches a run. A change of `character` writes an `update_agent` receipt with `character` and `character_before` in its result. A `card` becomes a new version; existing versions never change, and a card equal to one the agent already has reuses it. A card or `connection_id` changes what the agent does: unless it equals what the agent runs (`settings_save.status: unchanged`, no new settings), the save makes new settings of it and activates them (`applied`). `connection_id` alone saves the card the agent runs now on that connection; without a card or connection the agent's current ones are used. Send `expected_revisions`, the `behavior_revision` and `agent.activation_revision` you read, with a card or a `connection_id`: when either has moved the save is 409 REVISION_CONFLICT with `details.reason_code` `settings_changed`, and nothing is saved. Without it, a card or connection that is not what is saved already is refused the same way. The other fields change alone and need no revision. Refused settings (`failed`, with their `reason`) keeps the card version and leaves the request as the agent's `draft`; a save a newer one replaced answers `superseded` and changes nothing. `security_level` (`reduced`, `standard` or `highest`) sets how strong a fence the agent's workers run inside: it changes the row only, makes no new settings version, leaves the settings id and `activation_revision` as they are, and applies from the next worker that starts, not to one already running. `reduced` and `standard` are accepted unless below the installation's lowest worker level, which is refused first with 400 and `details.reason_code` `isolation_level_below_lowest`; where the installation has prepared no standard runtime, workers start at `reduced` instead once launches read the level. `highest`, where the installation has prepared no runtime for it, is refused with 400 and `details.reason_code` `isolation_level_unavailable`; asking for the level the agent already has is never refused. A change writes an `update_agent` receipt with `security_level` and `security_level_before` in its result; saving the value already stored writes none. The body is at most 320 KiB for a console session of a workspace owner, so `card.agents_md` can reach its 256 KiB, and the usual 64 KiB for a member's console session (413 beyond it). An API key gets 403 `web_session_required` whatever the size. `docker_policy` (`repository` or `blocked`) says whether the agent's workers may be given Docker: `repository`, the default, leaves it to the attached repository's file, and `blocked` is the owner's refusal, which always wins; no value turns Docker on by itself. Nothing reads the value yet when a worker starts, so for now it changes no behavior. It changes the row only, makes no new settings version, and a change writes an `update_agent` receipt with `docker_policy` and `docker_policy_before` in its result; saving the value already stored writes none. Owners and the agent's managers; API keys are refused.",
    auth: "session",
    body: updateAgentRequestSchema,
    success: { status: 200, schema: saveAgentResponseSchema },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  deleteAgent: {
    method: "delete",
    path: "/v1/agents/{id}",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Delete an agent",
    description:
      "The agent starts no new session from then on, on the web, the API or Slack. In the same transaction its Slack app identities, its channel bindings and the API keys made for it are revoked, and its sessions are stopped: a running turn ends `failed` and a queued one `cancelled`, both with `terminal_reason` `agent_deleted`, and open approvals and questions are cancelled with that `closed_reason`. Its Slack app stays in Slack, cut off from Werft: call `deleteSlackApp` before this to delete the app too, along with what came from Slack through it. Its sessions stay readable, with the agent's name, and take no message, continued turn, resume, `start_fresh`, `retry_restore` or fork: 403 with `details.reason_code` `agent_deleted`. Writing to GitHub from them (a push, a pull request, a comment, a review, a merge or a workflow run) is refused the same way, a push approved before the deletion included. Their title and sharing can still change. From then on every `/v1/agents/{id}` route answers 404 for it, a second delete included, and lists and counts leave it out; its slug is free for a new agent. The row is kept. All of its memory is deleted for good in the same transaction, that in folders the caller does not see included; the answer is the same whether there was any. Owners and the agent's managers; API keys are refused. Writes a `delete_agent` receipt, whose `memory_files`, how many memory files went, is shown to the primary owner alone.",
    auth: "session",
    success: {
      status: 200,
      schema: deleteAgentResponseSchema,
      description: "`receipt_id` names its `delete_agent` receipt.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  saveAgentSettings: {
    method: "post",
    path: "/v1/agents/{id}/settings",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Save a version's settings on a provider connection",
    description:
      "The settings id is a hash of the card, the connection and the resolved runtime settings; saving the same content again returns the stored settings with `created: false`. A model the connection does not offer, or a connection that is not enabled, answers 422. Repositories are not part of this request: they are saved with `PUT /v1/agents/{id}/github/settings`, and a body that names `repository_id` or `github` is 400. An agent without GitHub settings keeps the repository and the pin of its active settings; while the active settings are ones this build cannot read, it answers 409 AGENT_SETTINGS_UNAVAILABLE with `details.reason_code` `settings_unreadable` and the active `settings_id`. GitHub settings saved for the first time during the request answer 409 REVISION_CONFLICT: send it again. A skill the agent must have that these settings cannot run answers 422 with its `reason_code` and `bundle`. This call approves and activates nothing.",
    auth: "session",
    body: named("SaveAgentSettingsRequest", createAgentReleaseRequestSchema),
    success: {
      status: 200,
      schema: named(
        "SaveAgentSettingsResponse",
        createAgentReleaseResponseSchema,
      ),
    },
    errors: [400, 401, 403, 404, 409, 413, 422, 503],
    errorCodes: { 409: ["REVISION_CONFLICT", "AGENT_SETTINGS_UNAVAILABLE"] },
    idempotent: false,
  },
  activateAgent: {
    method: "post",
    path: "/v1/agents/{id}/activate",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Point the agent at saved settings (compare-and-swap)",
    description:
      "`expected_revision` is the agent's current `activation_revision` (-1 before the first activation); a stale one answers 409 REVISION_CONFLICT. Sending the same activation again is a no-op with a null `receipt_id`. Settings whose connection is disabled or whose model left the connection's list answer 409 AGENT_SETTINGS_UNAVAILABLE and have to be saved again, and so do ones made by a runtime this release no longer runs (`details.reason_code` `connection_missing`, even when a connection of a current kind took its id since); stored settings of this agent that this build cannot read answer it with `details.reason_code` `settings_unreadable` (such settings of another agent answer 404). Sessions already pinned keep their settings.",
    auth: "session",
    body: activateAgentRequestSchema,
    success: { status: 200, schema: activateAgentResponseSchema },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: ["REVISION_CONFLICT", "AGENT_SETTINGS_UNAVAILABLE"],
    },
    idempotent: false,
  },
  listUsableAgents: {
    method: "get",
    path: "/v1/usable-agents",
    tag: "Agents",
    summary: "The agents the caller could start a session with now",
    description:
      "Every agent `POST /v1/sessions` would accept a start on for this caller at this request, oldest `created_at` first (ties by `id`), 200 per page. `next_cursor` is present only when more follow: pass it back as `cursor` for the next page; on the last page it is left out, so a reader that does not know it still gets the first page as before. The page is cut after every check below, so an agent left out never pushes a usable one off the page. A cursor that does not decode to a position in that order answers 400. The agent is `active` with an `active_settings_id`, the caller may use it (open to the workspace; or a private agent whose teams the caller is in, or that the caller administers or manages, or a workspace owner), and the settings' connection is still in the catalog and their spec verified. A key bound to an agent lists that agent alone when it could start there, and a service key bound to none lists the agents open to the workspace. A private agent the caller may not use is not in the list, and nothing in the answer tells that it exists. Caller limits (`GET /v1/agents/{id}/caller-limits`) remove no agent from the list. Needs `sessions:write`. `id` is what to send as `agent_id`.",
    scope: "write",
    query: listUsableAgentsQuerySchema,
    success: {
      status: 200,
      schema: listUsableAgentsResponseSchema,
      description: "The agents a start would accept, oldest first.",
      example: {
        items: [
          {
            id: EXAMPLE_AGENT_ID,
            slug: "finance",
            name: "Finance analyst",
            description: "Reads the quarterly reports and flags outliers.",
            managing_team_name: "Finance",
            active_settings_id: "rel_example",
          },
        ],
      },
    },
    errors: [400, 401, 403, 503],
  },
  listConnectionOptions: {
    method: "get",
    path: "/v1/connections",
    tag: "Agents",
    summary: "The enabled provider connections an agent's settings name",
    description:
      "Lists the enabled provider connections of the installation by `id`, with `kind`, `billing` and the `models` an agent's card may name on each. An agent's settings name one of them as `connection_id` and run the card's model on it. Never an endpoint or credential. Any member of the workspace reads it.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: listConnectionOptionsResponseSchema,
      description: "The enabled connections ordered by `id`.",
      example: {
        items: [
          {
            id: "anthropic-main",
            kind: "anthropic",
            billing: "metered",
            models: ["claude-sonnet-5-6", "claude-haiku-5-5"],
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
});
