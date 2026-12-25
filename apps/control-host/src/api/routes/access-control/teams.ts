import {
  addAgentAdminRequestSchema,
  addTeamMemberRequestSchema,
  agentAdminChangeResponseSchema,
  agentAdminParamsSchema,
  agentAdminsViewSchema,
  agentIdParamsSchema,
  assignOwnerlessAgentAdminResponseSchema,
  createTeamRequestSchema,
  deleteTeamResponseSchema,
  getManagingTeamReviewResponseSchema,
  getTeamResponseSchema,
  listAdministeredAgentsResponseSchema,
  listMyTeamsQuerySchema,
  listMyTeamsResponseSchema,
  listOwnerlessAgentsResponseSchema,
  listTeamsQuerySchema,
  listTeamsResponseSchema,
  managingTeamChangePreviewSchema,
  previewManagingTeamChangeQuerySchema,
  putTeamBudgetLimitRequestSchema,
  putTeamBudgetLimitResponseSchema,
  reviewManagingTeamChangeRequestSchema,
  searchSlackChannelsQuerySchema,
  searchSlackChannelsResponseSchema,
  setAgentManagingTeamRequestSchema,
  setAgentManagingTeamResponseSchema,
  setTeamManagingChannelRequestSchema,
  setTeamMemberRoleRequestSchema,
  teamBudgetLimitResponseSchema,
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

  apiRoute(router, "addTeamMember", async (context) => {
    const params = requireParams(context, teamIdParamsSchema);
    const body = await parseJsonBody(context, addTeamMemberRequestSchema);
    const changed = await teams.addTeamMember(
      context.get("caller"),
      params.team_id,
      body.user_id,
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

  apiRoute(router, "getTeamBudgetLimit", async (context) => {
    const params = requireParams(context, teamIdParamsSchema);
    const read = await teams.getTeamBudgetLimit(
      context.get("caller"),
      params.team_id,
    );
    return jsonWithSchema(context, teamBudgetLimitResponseSchema, read);
  });

  apiRoute(router, "putTeamBudgetLimit", async (context) => {
    const params = requireParams(context, teamIdParamsSchema);
    const body = await parseJsonBody(context, putTeamBudgetLimitRequestSchema);
    const saved = await teams.putTeamBudgetLimit(
      context.get("caller"),
      params.team_id,
      body,
    );
    return jsonWithSchema(context, putTeamBudgetLimitResponseSchema, saved);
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

  apiRoute(router, "listAgentAdmins", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const admins = await agentAdmins.listAgentAdmins(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(context, agentAdminsViewSchema, admins);
  });

  apiRoute(router, "addAgentAdmin", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(context, addAgentAdminRequestSchema);
    const [kind, subjectId] =
      body.user_id !== undefined
        ? (["users", body.user_id] as const)
        : (["teams", body.team_id ?? ""] as const);
    const changed = await agentAdmins.addAgentAdmin(
      context.get("caller"),
      params.id,
      kind,
      subjectId,
    );
    return jsonWithSchema(context, agentAdminChangeResponseSchema, changed);
  });

  apiRoute(router, "removeAgentAdmin", async (context) => {
    const params = requireParams(context, agentAdminParamsSchema);
    const changed = await agentAdmins.removeAgentAdmin(
      context.get("caller"),
      params.id,
      params.kind,
      params.subject_id,
    );
    return jsonWithSchema(context, agentAdminChangeResponseSchema, changed);
  });

  apiRoute(router, "listOwnerlessAgents", async (context) => {
    const listed = await agentAdmins.listOwnerlessAgents(context.get("caller"));
    return jsonWithSchema(context, listOwnerlessAgentsResponseSchema, listed);
  });

  apiRoute(router, "assignOwnerlessAgentAdmin", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(context, addAgentAdminRequestSchema);
    const [kind, subjectId] =
      body.user_id !== undefined
        ? (["users", body.user_id] as const)
        : (["teams", body.team_id ?? ""] as const);
    const assigned = await agentAdmins.assignOwnerlessAgentAdmin(
      context.get("caller"),
      params.id,
      kind,
      subjectId,
    );
    return jsonWithSchema(
      context,
      assignOwnerlessAgentAdminResponseSchema,
      assigned,
    );
  });

  apiRoute(router, "listAdministeredAgents", async (context) => {
    const listed = await agentAdmins.listAdministeredAgents(
      context.get("caller"),
    );
    return jsonWithSchema(
      context,
      listAdministeredAgentsResponseSchema,
      listed,
    );
  });
}
