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
import type {
  AgentAdminService,
  ManagingTeamService,
  TeamService,
} from "@werft-ai/platform";
import type { SlackChannelSearchService } from "../../../wiring/chat-slack.ts";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";

export function registerTeamRoutes(
  router: ApiRouter,
  teams: TeamService,
  agentAdmins: AgentAdminService,
  managingTeams: ManagingTeamService,
  slackChannels: Pick<
    SlackChannelSearchService,
    "searchWorkspacePublicChannels"
  >,
) {
  apiRoute(router, "createTeam", async (context) => {
    const body = await parseJsonBody(context, createTeamRequestSchema);
    const created = await teams.createTeam(context.get("caller"), body);
    return jsonWithSchema(context, teamChangeResponseSchema, created, 201);
  });

  apiRoute(router, "listTeams", async (context) => {
    const query = requireQuery(context, listTeamsQuerySchema);
    const listed = await teams.listTeams(context.get("caller"), query);
    return jsonWithSchema(context, listTeamsResponseSchema, listed);
  });

  apiRoute(router, "listMyTeams", async (context) => {
    const query = requireQuery(context, listMyTeamsQuerySchema);
    const listed = await teams.listMyTeams(context.get("caller"), query);
    return jsonWithSchema(context, listMyTeamsResponseSchema, listed);
  });

  apiRoute(router, "getTeam", async (context) => {
    const params = requireParams(context, teamIdParamsSchema);
    const team = await teams.getTeam(context.get("caller"), params.team_id);
    return jsonWithSchema(context, getTeamResponseSchema, team);
  });

  apiRoute(router, "updateTeam", async (context) => {
    const params = requireParams(context, teamIdParamsSchema);
    const body = await parseJsonBody(context, updateTeamRequestSchema);
    const changed = await teams.renameTeam(
      context.get("caller"),
      params.team_id,
      body,
    );
    return jsonWithSchema(context, teamChangeResponseSchema, changed);
  });

  apiRoute(router, "searchTeamSlackChannels", async (context) => {
    const params = requireParams(context, teamIdParamsSchema);
    const query = requireQuery(context, searchSlackChannelsQuerySchema);
    const caller = context.get("caller");
    await teams.requireChannelSearch(caller, params.team_id);
    // Public channels only: a private one's name is not for everyone who may
    // name the team's channel.
    const found = await slackChannels.searchWorkspacePublicChannels(
      caller.ownerId,
      query,
    );
    return jsonWithSchema(
      context,
      searchSlackChannelsResponseSchema,
      found.page,
    );
  });

  apiRoute(router, "setTeamManagingChannel", async (context) => {
    const params = requireParams(context, teamIdParamsSchema);
    const body = await parseJsonBody(
      context,
      setTeamManagingChannelRequestSchema,
    );
    const changed = await teams.setManagingChannel(
      context.get("caller"),
      params.team_id,
      body,
    );
    return jsonWithSchema(context, teamChangeResponseSchema, changed);
  });

  apiRoute(router, "deleteTeam", async (context) => {
    const params = requireParams(context, teamIdParamsSchema);
    const deleted = await teams.deleteTeam(
      context.get("caller"),
      params.team_id,
    );
    return jsonWithSchema(context, deleteTeamResponseSchema, deleted);
  });

  apiRoute(router, "listTeamMemberCandidates", async (context) => {
    const params = requireParams(context, teamIdParamsSchema);
    const query = requireQuery(context, listMemberCandidatesQuerySchema);
    const found = await teams.listTeamMemberCandidates(
      context.get("caller"),
      params.team_id,
      query,
    );
    return jsonWithSchema(context, listMemberCandidatesResponseSchema, found);
  });

  apiRoute(router, "addTeamMember", async (context) => {
    const params = requireParams(context, teamIdParamsSchema);
    const body = await parseJsonBody(context, addTeamMemberRequestSchema);
    const changed = await teams.addTeamMember(
      context.get("caller"),
      params.team_id,
      body,
    );
    return jsonWithSchema(context, teamChangeResponseSchema, changed);
  });

  apiRoute(router, "removeTeamMember", async (context) => {
    const params = requireParams(context, teamMemberParamsSchema);
    const changed = await teams.removeTeamMember(
      context.get("caller"),
      params.team_id,
      params.user_id,
    );
    return jsonWithSchema(context, teamChangeResponseSchema, changed);
  });

  apiRoute(router, "setTeamMemberRole", async (context) => {
    const params = requireParams(context, teamMemberParamsSchema);
    const body = await parseJsonBody(context, setTeamMemberRoleRequestSchema);
    const changed = await teams.setTeamMemberRole(
      context.get("caller"),
      params.team_id,
      params.user_id,
      body,
    );
    return jsonWithSchema(context, teamChangeResponseSchema, changed);
  });

  apiRoute(router, "setAgentManagingTeam", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(
      context,
      setAgentManagingTeamRequestSchema,
    );
    const changed = await managingTeams.set(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, setAgentManagingTeamResponseSchema, changed);
  });

  apiRoute(router, "previewAgentManagingTeamChange", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, previewManagingTeamChangeQuerySchema);
    const preview = await managingTeams.preview(
      context.get("caller"),
      params.id,
      query.team_id,
    );
    return jsonWithSchema(context, managingTeamChangePreviewSchema, preview);
  });

  apiRoute(router, "getAgentManagingTeamReview", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const review = await managingTeams.review(context.get("caller"), params.id);
    return jsonWithSchema(context, getManagingTeamReviewResponseSchema, review);
  });

  apiRoute(router, "reviewAgentManagingTeamChange", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(
      context,
      reviewManagingTeamChangeRequestSchema,
    );
    const review = await managingTeams.markReviewed(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, getManagingTeamReviewResponseSchema, review);
  });

  apiRoute(router, "listAgentManagers", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const answer = await agentAdmins.listAgentManagers(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(context, agentManagersViewSchema, answer);
  });

  apiRoute(router, "listAgentManagerCandidates", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listMemberCandidatesQuerySchema);
    const found = await agentAdmins.listAgentManagerCandidates(
      context.get("caller"),
      params.id,
      query,
    );
    return jsonWithSchema(context, listMemberCandidatesResponseSchema, found);
  });

  apiRoute(router, "addAgentManager", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(context, addAgentManagerRequestSchema);
    const answer = await agentAdmins.addAgentManager(
      context.get("caller"),
      params.id,
      body.user_id,
    );
    return jsonWithSchema(context, agentManagersChangeResponseSchema, answer);
  });

  apiRoute(router, "removeAgentManager", async (context) => {
    const params = requireParams(context, agentManagerParamsSchema);
    const answer = await agentAdmins.removeAgentManager(
      context.get("caller"),
      params.id,
      params.user_id,
    );
    return jsonWithSchema(context, agentManagersChangeResponseSchema, answer);
  });

  apiRoute(router, "listAgentAdditionalTeams", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const answer = await agentAdmins.listAgentAdditionalTeams(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(context, agentAdditionalTeamsViewSchema, answer);
  });

  apiRoute(router, "addAgentAdditionalTeam", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(
      context,
      addAgentAdditionalTeamRequestSchema,
    );
    const answer = await agentAdmins.addAgentAdditionalTeam(
      context.get("caller"),
      params.id,
      body.team_id,
    );
    return jsonWithSchema(
      context,
      agentAdditionalTeamsChangeResponseSchema,
      answer,
    );
  });

  apiRoute(router, "removeAgentAdditionalTeam", async (context) => {
    const params = requireParams(context, agentAdditionalTeamParamsSchema);
    const answer = await agentAdmins.removeAgentAdditionalTeam(
      context.get("caller"),
      params.id,
      params.team_id,
    );
    return jsonWithSchema(
      context,
      agentAdditionalTeamsChangeResponseSchema,
      answer,
    );
  });

  apiRoute(router, "listAgentsWithoutManager", async (context) => {
    const listed = await agentAdmins.listAgentsWithoutManager(
      context.get("caller"),
    );
    return jsonWithSchema(
      context,
      listAgentsWithoutManagerResponseSchema,
      listed,
    );
  });

  apiRoute(router, "assignAgentManager", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(context, assignAgentManagerRequestSchema);
    const assigned = await agentAdmins.assignAgentManager(
      context.get("caller"),
      params.id,
      body.user_id !== undefined
        ? { kind: "user", id: body.user_id }
        : { kind: "team", id: body.team_id ?? "" },
    );
    return jsonWithSchema(context, assignAgentManagerResponseSchema, assigned);
  });

  apiRoute(router, "listAssignedAgents", async (context) => {
    const listed = await agentAdmins.listAssignedAgents(context.get("caller"));
    return jsonWithSchema(context, listAssignedAgentsResponseSchema, listed);
  });
}
