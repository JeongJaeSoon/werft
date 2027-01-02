import {
  addAgentAdditionalTeamRequestSchema,
  addAgentManagerRequestSchema,
  addTeamMemberRequestSchema,
  agentAdditionalTeamParamsSchema,
  agentAdditionalTeamsChangeResponseSchema,
  agentAdditionalTeamsViewSchema,
  agentIdParamsSchema,
  agentManagerParamsSchema,
  agentManagersChangeResponseSchema,
  agentManagersViewSchema,
  assignAgentManagerRequestSchema,
  assignAgentManagerResponseSchema,
  createTeamRequestSchema,
  deleteTeamResponseSchema,
  getManagingTeamReviewResponseSchema,
  getTeamResponseSchema,
  listAgentsWithoutManagerResponseSchema,
  listAssignedAgentsResponseSchema,
  listMemberCandidatesQuerySchema,
  listMemberCandidatesResponseSchema,
  listMyTeamsQuerySchema,
  listMyTeamsResponseSchema,
  listTeamsQuerySchema,
  listTeamsResponseSchema,
  managingTeamChangePreviewSchema,
  previewManagingTeamChangeQuerySchema,
  reviewManagingTeamChangeRequestSchema,
  searchSlackChannelsQuerySchema,
  searchSlackChannelsResponseSchema,
  setAgentManagingTeamRequestSchema,
  setAgentManagingTeamResponseSchema,
  setTeamManagingChannelRequestSchema,
  setTeamMemberRoleRequestSchema,
  teamChangeResponseSchema,
  teamIdParamsSchema,
  teamMemberParamsSchema,
  updateTeamRequestSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import {
  EXAMPLE_AGENT,
  EXAMPLE_RECEIPT_ID,
  EXAMPLE_TEAM,
  EXAMPLE_TEAM_ID,
  EXAMPLE_USER_ID,
} from "../shared.ts";

const EXAMPLE_TEAM_MEMBER_ID = "5b9e2d7c-1a4f-4c3b-9e8d-7f6a5b4c3d21";

const EXAMPLE_AGENT_MANAGERS = {
  managers: [
    {
      user_id: EXAMPLE_USER_ID,
      email: "ada@example.com",
      display_name: "Ada Owner",
      created_by: EXAMPLE_USER_ID,
      created_at: "2026-10-23T09:00:00Z",
    },
  ],
};

const EXAMPLE_AGENT_TEAMS = {
  additional_teams: [
    {
      team_id: EXAMPLE_TEAM_ID,
      name: EXAMPLE_TEAM.name,
      manager_names: ["Ada Owner", "Grace Member"],
      created_by: EXAMPLE_USER_ID,
      created_at: "2026-10-24T09:00:00Z",
    },
  ],
  managing_team: {
    team_id: "4d7b1c9e-2f3a-4b8d-9c6e-1a5f7d3b8e20",
    name: "Platform",
    manager_names: ["Ada Owner"],
  },
};

const EXAMPLE_FORMER_TEAM = {
  team_id: EXAMPLE_AGENT_TEAMS.managing_team.team_id,
  name: EXAMPLE_AGENT_TEAMS.managing_team.name,
};

const EXAMPLE_OWN_SECRET = {
  id: "7f2c4e6a-8b1d-4c3e-9a5f-6d7e8f9a0b1c",
  name: "release-bot",
  hosts: [{ host: "api.example.com", port: 443 }],
  fields: [
    {
      field_no: 1,
      env_name: "RELEASE_BOT_TOKEN",
      placement: "bearer",
      param_name: null,
      fake_prefix: "",
      fake_length: null,
    },
  ],
  methods: null,
  path_patterns: [],
  updated_at: "2026-12-01T09:00:00.000Z",
  updated_by: EXAMPLE_USER_ID,
};

const EXAMPLE_OWN_CONNECTIONS = {
  secrets: [EXAMPLE_OWN_SECRET],
  addresses: [],
  mcp_servers: [],
  repositories: [{ id: "web", name: "acme/web" }],
};

const EXAMPLE_TEAM_REVIEW = {
  from: EXAMPLE_FORMER_TEAM,
  to: { team_id: EXAMPLE_TEAM_ID, name: EXAMPLE_TEAM.name },
  changed_at: "2026-12-24T05:16:00.000Z",
  cut: EXAMPLE_OWN_CONNECTIONS,
  paused_routine_count: 2,
  removed_managers: ["Grace Member"],
  revoked_api_key_count: 1,
  cancelled_request_count: 1,
  earlier_api_key_count: 0,
  to_review: ["connections", "repositories", "routines"],
};

const TEAM_PAGES =
  "By `name`, then `id`, `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400; a cursor only positions the read, so one from another workspace shows nothing of it. A team renamed while the pages are read can show twice or not at all; every other team shows once.";

const TEAMS_TEAM_ID_PARAMETER = "The team's id.";

export const teamsApi = defineApi({
  createTeam: {
    method: "post",
    path: "/v1/teams",
    tag: "Teams",
    summary: "Create a team",
    description:
      "Owners (`team.manage`). A live team's name is unique in its workspace (409 ALREADY_EXISTS). Writes a `create_team` receipt.",
    auth: "session",
    body: createTeamRequestSchema,
    requestExample: { name: EXAMPLE_TEAM.name },
    success: {
      status: 201,
      schema: teamChangeResponseSchema,
      description:
        "The team, created with no members; `receipt_id` names its `create_team` receipt.",
      example: {
        team: { ...EXAMPLE_TEAM, member_count: 0, revision: 1 },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"] },
    idempotent: false,
  },
  listTeams: {
    method: "get",
    path: "/v1/teams",
    tag: "Teams",
    summary: "The workspace's teams, by name",
    description: `Every member reads it. \`member_count\` counts the active people only. \`managers\` names the team's active managers, earliest added first, each by \`user_id\`, \`display_name\` and \`photo_url\` alone. Archived teams are left out. \`q\` keeps the teams whose name contains it, ignoring case. \`total\` is how many teams match on all pages. ${TEAM_PAGES}`,
    scope: "read",
    auth: "session",
    query: listTeamsQuerySchema,
    success: {
      status: 200,
      schema: listTeamsResponseSchema,
      description: "A page of the workspace's live teams.",
      example: {
        items: [
          {
            ...EXAMPLE_TEAM,
            managers: [{ user_id: EXAMPLE_USER_ID, display_name: "Ada" }],
          },
        ],
        next_cursor: null,
        total: 1,
      },
    },
    errors: [400, 401, 403, 503],
  },
  listMyTeams: {
    method: "get",
    path: "/v1/my-teams",
    tag: "Teams",
    summary: "The teams the caller belongs to",
    description: `Any signed-in person, as of this request: each team's id and name and the caller's \`role\` in it (\`manager\` or \`member\`), never who else is in it. ${TEAM_PAGES}`,
    auth: "session",
    query: named("ListMyTeamsQuery", listMyTeamsQuerySchema),
    success: {
      status: 200,
      schema: listMyTeamsResponseSchema,
      description: "The caller's live teams, by name.",
      example: {
        items: [
          {
            id: EXAMPLE_TEAM_ID,
            name: EXAMPLE_TEAM.name,
            role: "manager",
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 503],
  },
  getTeam: {
    method: "get",
    path: "/v1/teams/{team_id}",
    params: teamIdParamsSchema,
    parameters: { team_id: TEAMS_TEAM_ID_PARAMETER },
    tag: "Teams",
    summary: "A team and its members",
    description:
      "An owner, and a person in the team now, read all of it (`TeamDetail`); `email` is for owners alone. Any other member reads its public view (`TeamPublicDetail`): the active people in it, each by `user_id`, `display_name` and `role` alone.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: getTeamResponseSchema,
      description: "The team and the people in it now.",
      example: {
        ...EXAMPLE_TEAM,
        members: [
          {
            user_id: EXAMPLE_USER_ID,
            email: "ada@example.com",
            display_name: "Ada Owner",
            role: "manager",
            added_by: EXAMPLE_USER_ID,
            added_at: "2026-10-23T09:00:00Z",
            disabled_at: null,
          },
          {
            user_id: EXAMPLE_TEAM_MEMBER_ID,
            email: "grace@example.com",
            display_name: null,
            role: "member",
            added_by: EXAMPLE_USER_ID,
            added_at: "2026-10-24T09:00:00Z",
            disabled_at: "2026-10-25T09:00:00Z",
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
  updateTeam: {
    method: "patch",
    path: "/v1/teams/{team_id}",
    params: teamIdParamsSchema,
    parameters: { team_id: TEAMS_TEAM_ID_PARAMETER },
    tag: "Teams",
    summary: "Rename a team",
    description:
      "Writes a `rename_team` receipt unless the name is unchanged (`receipt_id` null).",
    auth: "session",
    body: named("UpdateTeamRequest", updateTeamRequestSchema),
    requestExample: { name: "research leads" },
    success: {
      status: 200,
      schema: teamChangeResponseSchema,
      description: "The team after the rename.",
      example: {
        team: { ...EXAMPLE_TEAM, name: "research leads", revision: 4 },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"] },
    idempotent: false,
  },
  searchTeamSlackChannels: {
    method: "get",
    path: "/v1/teams/{team_id}/slack-channels",
    params: teamIdParamsSchema,
    parameters: { team_id: TEAMS_TEAM_ID_PARAMETER },
    tag: "Teams",
    summary: "Search the public Slack channels for a team's managing channel",
    description:
      "For the picker of the team's managing channel (`PUT /v1/teams/{team_id}/managing-slack-channel`), open to whoever may name it: a workspace owner or anyone active in the team. Channels whose name starts with `q` (any case, a leading `#` ignored), `limit` per page (default 20, at most 50), read with the bot of an agent app of the workspace that is installed. Only public channels are listed: a private channel's name is not shown to everyone who may name the team's, so a private channel is named by its id or link. `is_member` says whether that bot is in the channel. When no agent's Slack app is installed the answer is 409 SLACK_NOT_INSTALLED and the id is pasted instead. Pages and cursors work as in `GET /v1/agents/{id}/slack/channels`.",
    auth: "session",
    query: searchSlackChannelsQuerySchema,
    success: {
      status: 200,
      schema: searchSlackChannelsResponseSchema,
      description: "One page of matching public channels.",
      example: {
        items: [
          {
            id: "C0DEPLOY1",
            name: "deploy",
            is_private: false,
            is_member: true,
          },
        ],
        next_cursor: null,
        truncated: false,
        stale: false,
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: {
      400: ["BAD_REQUEST", "CURSOR_EXPIRED"],
      409: ["SLACK_NOT_INSTALLED"],
    },
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when Slack is rate limiting with no list read yet (`Retry-After` is Slack's), or when Slack does not answer.",
    },
  },
  setTeamManagingChannel: {
    method: "put",
    path: "/v1/teams/{team_id}/managing-slack-channel",
    params: teamIdParamsSchema,
    parameters: { team_id: TEAMS_TEAM_ID_PARAMETER },
    tag: "Teams",
    summary: "Name the Slack channel a team's agents announce themselves in",
    description:
      "The announcement of an agent the team manages goes to this channel when the agent is published (a Slack channel id, `C…` or `G…`, never a direct message); `channel_id` null takes it off. A workspace owner or anyone active in the team may set it. Writes a `set_team_managing_channel` receipt unless the channel is unchanged (`receipt_id` null).",
    auth: "session",
    body: setTeamManagingChannelRequestSchema,
    requestExample: { channel_id: "C0123ABCD" },
    success: {
      status: 200,
      schema: teamChangeResponseSchema,
      description: "The team after the change.",
      example: {
        team: {
          ...EXAMPLE_TEAM,
          managing_slack_channel_id: "C0123ABCD",
          managing_slack_channel: { name: "ops", is_private: false },
          revision: 4,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  deleteTeam: {
    method: "delete",
    path: "/v1/teams/{team_id}",
    params: teamIdParamsSchema,
    parameters: { team_id: TEAMS_TEAM_ID_PARAMETER },
    tag: "Teams",
    summary: "Delete a team",
    description:
      "Every agent the team administered loses it from the next request on; its members keep whatever they hold on their own. A team that is the managing team of a live agent is not deleted: 409 TEAM_MANAGES_AGENTS names those agents in `details.agent_ids`; give them another managing team first. Writes a `delete_team` receipt.",
    auth: "session",
    success: {
      status: 200,
      schema: deleteTeamResponseSchema,
      description:
        "The team is archived: from now on it answers 404 and lists leave it out. `receipt_id` names its `delete_team` receipt.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["TEAM_MANAGES_AGENTS"] },
    idempotent: false,
  },
  listTeamMemberCandidates: {
    method: "get",
    path: "/v1/teams/{team_id}/member-candidates",
    params: teamIdParamsSchema,
    parameters: { team_id: TEAMS_TEAM_ID_PARAMETER },
    tag: "Teams",
    summary: "People who can be added to a team",
    description:
      "Owners and the team's own managers (`team.members.manage`). The workspace's active members who are not in the team, each as a name and a photo. No email is answered or searched, and someone who has no name reads as null. It gives no access to the member list.",
    auth: "session",
    query: listMemberCandidatesQuerySchema,
    success: {
      status: 200,
      schema: listMemberCandidatesResponseSchema,
      description: "One page, whoever joined the workspace first coming first.",
      example: {
        items: [{ user_id: EXAMPLE_USER_ID, display_name: "Ada" }],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  addTeamMember: {
    method: "post",
    path: "/v1/teams/{team_id}/members",
    params: teamIdParamsSchema,
    parameters: { team_id: TEAMS_TEAM_ID_PARAMETER },
    tag: "Teams",
    summary: "Add a member of the workspace to a team",
    description:
      "Owners and the team's own managers. While the team has a role or a permission assigned (`GET /v1/workspace/permissions`), only owners: a team manager gets 403 FORBIDDEN with `details.reason_code: team_has_assignment` and asks an owner. No invite and no acceptance: the person is in the team at once, as `role` (`member` when left out). In a team nobody active manages, whoever is added becomes its `manager` whatever `role` says. A disabled member is not found. Writes an `add_team_member` receipt naming the person, unless they already were in (`receipt_id` null).",
    auth: "session",
    body: addTeamMemberRequestSchema,
    requestExample: { user_id: EXAMPLE_TEAM_MEMBER_ID },
    success: {
      status: 200,
      schema: teamChangeResponseSchema,
      description: "The team with the person in it.",
      example: { team: EXAMPLE_TEAM, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  removeTeamMember: {
    method: "delete",
    path: "/v1/teams/{team_id}/members/{user_id}",
    params: teamMemberParamsSchema,
    parameters: { team_id: TEAMS_TEAM_ID_PARAMETER },
    tag: "Teams",
    summary: "Take a member out of a team",
    description:
      "Owners and the team's own managers, themselves too. While the team has a role or a permission assigned (`GET /v1/workspace/permissions`), only owners: a team manager gets 403 FORBIDDEN with `details.reason_code: team_has_assignment` and asks an owner. What the person held through the team ends from their next request. A disabled member is not changed: 409 MEMBER_DISABLED, nothing written; reactivate them first. Taking out the last active member of a team that manages a live agent answers 409 LAST_AGENT_MANAGER with those agents in `details.agent_ids`, nothing written; add another member first. Taking out the team's last active manager while other active members stay answers 409 LAST_TEAM_MANAGER, nothing written; make one of them a manager first. Writes a `remove_team_member` receipt naming the person, unless they were not in (`receipt_id` null).",
    auth: "session",
    success: {
      status: 200,
      schema: teamChangeResponseSchema,
      description: "The team without the person.",
      example: {
        team: {
          ...EXAMPLE_TEAM,
          name: "research leads",
          member_count: 1,
          revision: 5,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: {
      409: ["MEMBER_DISABLED", "LAST_AGENT_MANAGER", "LAST_TEAM_MANAGER"],
    },
    idempotent: false,
  },
  setTeamMemberRole: {
    method: "patch",
    path: "/v1/teams/{team_id}/members/{user_id}",
    params: teamMemberParamsSchema,
    parameters: { team_id: TEAMS_TEAM_ID_PARAMETER },
    tag: "Teams",
    summary: "Make someone in a team its manager or a member",
    description:
      "Owners and the team's own managers. A `manager` of a team manages the agents it is the managing team of or was added to, and who is in the team; a `member` uses those agents, answers what they ask and stops them. Lowering the team's last active manager answers 409 LAST_TEAM_MANAGER, nothing written; make someone else a manager first. A person not in the team is 404; a disabled member is 409 MEMBER_DISABLED with nothing written. Writes a `set_team_member_role` receipt naming the person, unless the role is unchanged (`receipt_id` null).",
    auth: "session",
    body: setTeamMemberRoleRequestSchema,
    requestExample: { role: "manager" },
    success: {
      status: 200,
      schema: teamChangeResponseSchema,
      description: "The team after the change.",
      example: { team: EXAMPLE_TEAM, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["MEMBER_DISABLED", "LAST_TEAM_MANAGER"] },
    idempotent: false,
  },
  listAgentManagers: {
    method: "get",
    path: "/v1/agents/{id}/managers",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The people named an agent's managers",
    description:
      "Lists the people named agent managers of this agent, and only them. The team managers of its managing team and of its additional teams manage it as well and are not in this list: `GET /v1/agents/{id}/additional-teams` names them. Read by owners, the agent's managers, the people in its managing team and the people in its additional teams (`agent.settings_read`); to anyone else the agent does not exist (404).",
    auth: "session",
    success: {
      status: 200,
      schema: named("AgentManagers", agentManagersViewSchema),
      description: "The people named the agent's managers.",
      example: EXAMPLE_AGENT_MANAGERS,
    },
    errors: [401, 403, 404, 503],
  },
  listAgentManagerCandidates: {
    method: "get",
    path: "/v1/agents/{id}/manager-candidates",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "People who can be named an agent's managers",
    description:
      "Owners and the agent's managers (`agent.managers.manage`). The workspace's active members not named managers of this agent, each as a name and a photo. No email is answered or searched, and someone who has no name reads as null. It gives no access to the member list.",
    auth: "session",
    query: listMemberCandidatesQuerySchema,
    success: {
      status: 200,
      schema: listMemberCandidatesResponseSchema,
      description: "One page, whoever joined the workspace first coming first.",
      example: {
        items: [{ user_id: EXAMPLE_USER_ID, display_name: "Ada" }],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  addAgentManager: {
    method: "post",
    path: "/v1/agents/{id}/managers",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Name a person an agent's manager",
    description:
      "Owners and the agent's managers (`agent.managers.manage`). An id that names no active member of the workspace is 404. Writes an `add_agent_manager` receipt unless they already were one (`receipt_id` null).",
    auth: "session",
    body: addAgentManagerRequestSchema,
    requestExample: { user_id: EXAMPLE_USER_ID },
    success: {
      status: 200,
      schema: agentManagersChangeResponseSchema,
      description: "The people named after the change.",
      example: { ...EXAMPLE_AGENT_MANAGERS, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  removeAgentManager: {
    method: "delete",
    path: "/v1/agents/{id}/managers/{user_id}",
    params: agentManagerParamsSchema,
    tag: "Agents",
    summary: "Stop a person being an agent's manager",
    description:
      "Owners and the agent's managers (`agent.managers.manage`). Writes a `remove_agent_manager` receipt unless they were not one (`receipt_id` null). A team manager of a team the agent has still manages it.",
    auth: "session",
    success: {
      status: 200,
      schema: agentManagersChangeResponseSchema,
      description: "The people named after the change.",
      example: { managers: [], receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  listAgentAdditionalTeams: {
    method: "get",
    path: "/v1/agents/{id}/additional-teams",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The teams an agent has",
    description:
      "The agent's managing team, and the teams added to it. The team managers of each manage the agent: `manager_names` has the display names of the active ones and nothing else about them. The people in an additional team see the agent and what it does, stop it in an emergency, make and pause its routines and answer its requests; they do not change its settings. Read by the same people as `GET /v1/agents/{id}/managers`.",
    auth: "session",
    success: {
      status: 200,
      schema: named("AgentAdditionalTeams", agentAdditionalTeamsViewSchema),
      description: "The managing team and the additional teams.",
      example: EXAMPLE_AGENT_TEAMS,
    },
    errors: [401, 403, 404, 503],
  },
  addAgentAdditionalTeam: {
    method: "post",
    path: "/v1/agents/{id}/additional-teams",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Add a team to an agent",
    description:
      "Owners only (`team.manage` with `agent.managers.manage`): the team's managers manage the agent from then on, so the agent's own managers get 403 FORBIDDEN (`details.reason_code` `role`). A role lost during the request is read again when the team is saved: 403 `team_not_allowed` while the caller still manages the agent, `role` once they no longer do. An id that names no team of the workspace is 404. Writes an `add_additional_team` receipt unless the team already was added (`receipt_id` null).",
    auth: "session",
    body: addAgentAdditionalTeamRequestSchema,
    requestExample: { team_id: EXAMPLE_TEAM_ID },
    success: {
      status: 200,
      schema: agentAdditionalTeamsChangeResponseSchema,
      description: "The agent's teams after the change.",
      example: { ...EXAMPLE_AGENT_TEAMS, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  removeAgentAdditionalTeam: {
    method: "delete",
    path: "/v1/agents/{id}/additional-teams/{team_id}",
    params: agentAdditionalTeamParamsSchema,
    tag: "Agents",
    summary: "Take an additional team off an agent",
    description:
      "Owners and the agent's managers (`agent.managers.manage`). Writes a `remove_additional_team` receipt unless the team was not added (`receipt_id` null). The managing team is not one of these and stays; `PUT /v1/agents/{id}/managing-team` changes it.",
    auth: "session",
    success: {
      status: 200,
      schema: agentAdditionalTeamsChangeResponseSchema,
      description: "The agent's teams after the change.",
      example: {
        ...EXAMPLE_AGENT_TEAMS,
        additional_teams: [],
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  setAgentManagingTeam: {
    method: "put",
    path: "/v1/agents/{id}/managing-team",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Set an agent's managing team",
    description:
      "The managing team's managers manage the agent. Owners and the agent's own managers. An owner names any live team; anyone else only a team they are in (403 FORBIDDEN, `details.reason_code` `team_not_allowed`). A team that is not in the workspace or is deleted is 404 for an owner. `team_id` cannot be null: every agent has a managing team, and this changes which one. A team nobody active manages answers 409 LAST_AGENT_MANAGER with `details.reason_code` `team_without_manager` and the agent in `details.agent_ids`, nothing written. The people in the former team lose the agent from their next request.\n\nIts settings go over as they are. What is not named in `keep` is cut in the same transaction: the agent's own secrets with their addresses, its own allowed addresses, its own MCP connections, its repositories, the managers named one by one and its API keys, which are revoked. A list left out of `keep`, or `keep` left out, cuts all of its kind.\n\nSend the `revision` of the preview as `expected_revision`. When the agent gained or lost any of these since, nothing is written: 409 REVISION_CONFLICT with `details.reason_code` `preview_changed`, so preview the change again. A `keep` without `expected_revision` answers the same when it leaves out something the agent has. `team_id` alone cuts all of it as it is now.\n\nIts routines are paused (`paused_reason` `managing_team_changed`) and the approvals and questions its sessions wait on and its open requests to allow an address are cancelled, with whoever asked told. What the workspace opens to every agent stays, and running sessions go on without what was cut. A session shared with the team stays with the team that managed the agent when it was shared. Writes a `set_agent_managing_team` receipt that names what was cut, unless the team is unchanged (`receipt_id` null).",
    auth: "session",
    body: setAgentManagingTeamRequestSchema,
    requestExample: {
      team_id: EXAMPLE_TEAM_ID,
      expected_revision: "9c41e07b",
      keep: { secret_ids: [EXAMPLE_OWN_SECRET.id] },
    },
    success: {
      status: 200,
      schema: setAgentManagingTeamResponseSchema,
      description: "The agent with its managing team.",
      example: { agent: EXAMPLE_AGENT, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["LAST_AGENT_MANAGER", "REVISION_CONFLICT"] },
    idempotent: false,
  },
  previewAgentManagingTeamChange: {
    method: "get",
    path: "/v1/agents/{id}/managing-team/change",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "What changing an agent's managing team would do",
    description:
      "What `PUT /v1/agents/{id}/managing-team` to the team `team_id` would cut, stop and open now, for whoever may make that change; refused as the change is. Writes nothing and holds nothing: send its `revision` with the change, which is refused when the lists are others by then. `admins` leaves out the new team and its managers, who manage the agent through it. A secret is named with its addresses, never its value. `team_talks` tells whether each team has talked with the agent: a team reads its own conversation alone, and finds it again when it manages the agent again. A team that manages the agent already is 409 REVISION_CONFLICT.",
    auth: "session",
    query: previewManagingTeamChangeQuerySchema,
    success: {
      status: 200,
      schema: managingTeamChangePreviewSchema,
      description: "What the change would do.",
      example: {
        revision: "9c41e07b",
        from: EXAMPLE_FORMER_TEAM,
        to: { ...EXAMPLE_TEAM_REVIEW.to, member_count: 4 },
        connections: EXAMPLE_OWN_CONNECTIONS,
        routines_on: 2,
        waiting_requests: 1,
        managers: [{ user_id: EXAMPLE_USER_ID, name: "Ada", team_names: [] }],
        additional_teams: [],
        api_keys: [],
        from_team_may_use: true,
        memory_file_count: 5,
        team_talks: { from: true, to: false },
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["LAST_AGENT_MANAGER", "REVISION_CONFLICT"] },
  },
  getAgentManagingTeamReview: {
    method: "get",
    path: "/v1/agents/{id}/managing-team/review",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "What the last change of an agent's managing team cut",
    description:
      "For the people who read the agent's settings: what the last change of its managing team cut and stopped, and in `to_review` the parts nobody went through yet. `cut` holds only what is still cut: a secret is back once the agent has one of that name, an address, an MCP server or a repository once it has it again. `earlier_api_key_count` counts live keys made before a change that revoked none, which an earlier release made. `review` is null for an agent whose team never changed.",
    auth: "session",
    success: {
      status: 200,
      schema: getManagingTeamReviewResponseSchema,
      description: "The last change, or null.",
      example: { review: EXAMPLE_TEAM_REVIEW },
    },
    errors: [401, 403, 404, 503],
  },
  reviewAgentManagingTeamChange: {
    method: "post",
    path: "/v1/agents/{id}/managing-team/review",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Mark a part of that change as gone through",
    description:
      "Owners and the agent's own managers. Takes `part` out of `to_review` for everyone. `changed_at` is the one that was shown: a later change of the team is left to be gone through anew. `api_keys` takes `keep: true` beside it, someone saying that the keys from before the change stay in use, and writes a `keep_agent_api_keys` receipt that names them; without it the part stays until every one of them is revoked. Turns nothing on and connects nothing.",
    auth: "session",
    body: reviewManagingTeamChangeRequestSchema,
    requestExample: {
      part: "connections",
      changed_at: EXAMPLE_TEAM_REVIEW.changed_at,
    },
    success: {
      status: 200,
      schema: getManagingTeamReviewResponseSchema,
      description: "The change after it.",
      example: {
        review: { ...EXAMPLE_TEAM_REVIEW, to_review: ["routines"] },
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  listAssignedAgents: {
    method: "get",
    path: "/v1/assigned-agents",
    tag: "Agents",
    summary: "The agents the caller administers",
    description:
      "Directly or through a team, as of this request, newest `created_at` first (ties by `id`, descending): what an agent's manager needs to issue that agent's own key.",
    auth: "session",
    success: { status: 200, schema: listAssignedAgentsResponseSchema },
    errors: [401, 403, 503],
  },
  listAgentsWithoutManager: {
    method: "get",
    path: "/v1/agents-without-manager",
    tag: "Agents",
    summary: "The agents no one manages",
    description:
      "Owners (`agent.without_manager.assign`); never an API key. The agents of the workspace whose `without_manager` is true now: not archived or deleted, and no enabled member manages them (as a person named to it, or as a team manager of its managing team or an additional team). Owners do not count unless they are one of those. Read at this request, so an agent leaves the list as soon as someone manages it, before a later pass clears `without_manager_since`. `reason` is `no_manager` when nobody is named to it, `managers_inactive` when only disabled people and teams with no active manager are. Earliest `without_manager_since` first, then those not yet marked, at most 100; `count` is how many there are.",
    auth: "session",
    success: {
      status: 200,
      schema: listAgentsWithoutManagerResponseSchema,
      description: "The agents no one manages now, and how many.",
      example: {
        items: [
          {
            agent: {
              ...EXAMPLE_AGENT,
              without_manager: true,
              without_manager_since: "2026-11-30T09:00:00Z",
            },
            reason: "managers_inactive",
          },
        ],
        count: 1,
      },
    },
    errors: [401, 403, 503],
  },
  assignAgentManager: {
    method: "post",
    path: "/v1/agents-without-manager/{id}/assignment",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Name a manager of an agent no one manages",
    description:
      "Owners (`agent.without_manager.assign`); never an API key. Names a person (`user_id`) agent manager, or adds a team (`team_id`), of an agent `GET /v1/agents-without-manager` lists. The person must be an enabled member, the team live with at least one enabled manager: anything else that would still leave the agent with no active manager is 409 MANAGER_SUBJECT_INACTIVE (`details.reason_code` `user_disabled`, `team_archived` or `team_without_manager`), and nothing is written. An id that names no member or team of the workspace is 404. An agent archived through the console or `DELETE /v1/agents/{id}` (which sets `deleted_at`) is 404. An agent that someone manages again, or a row whose `status` is `archived` with no `deleted_at`, is 409 AGENT_HAS_MANAGER: read the list again. A team whose members kept changing while it was named (three times over, the naming read 20 of its managers and, once it had locked them, none was still an active one) is 409 REVISION_CONFLICT: ask again. Writes an `assign_agent_manager` receipt.",
    auth: "session",
    body: assignAgentManagerRequestSchema,
    requestExample: { team_id: EXAMPLE_TEAM_ID },
    success: {
      status: 200,
      schema: assignAgentManagerResponseSchema,
      description: "The agent, now managed.",
      example: {
        agent: EXAMPLE_AGENT,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: [
        "MANAGER_SUBJECT_INACTIVE",
        "AGENT_HAS_MANAGER",
        "REVISION_CONFLICT",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT:
        "The session wording above does not apply: this request takes no revision, so do not add `expected_revision`. Three times over, the naming read 20 of the people in the team and, once it had locked them, none was still an active member of the team. Send the same request again.",
    },
    idempotent: false,
  },
});
