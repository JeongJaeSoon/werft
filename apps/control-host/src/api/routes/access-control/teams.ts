import type {
  AgentAdminService,
  ManagingTeamService,
  TeamService,
} from "@werft-ai/platform";
import type { SlackChannelSearchService } from "../../../wiring/chat-slack.ts";
import type { ApiRouter } from "../../app.ts";
import { teamsApi } from "../../definitions/access-control/teams.ts";
import { serve } from "../../serve.ts";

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
  serve(router, teamsApi, {
    createTeam: ({ caller, body }) => teams.createTeam(caller, body),
    listTeams: ({ caller, query }) => teams.listTeams(caller, query),
    listMyTeams: ({ caller, query }) => teams.listMyTeams(caller, query),
    getTeam: ({ caller, params }) => teams.getTeam(caller, params.team_id),
    updateTeam: ({ caller, params, body }) =>
      teams.renameTeam(caller, params.team_id, body),
    searchTeamSlackChannels: async ({ caller, params, query }) => {
      await teams.requireChannelSearch(caller, params.team_id);
      // Public channels only: a private one's name is not for everyone who may
      // name the team's channel.
      const found = await slackChannels.searchWorkspacePublicChannels(
        caller.ownerId,
        query,
      );
      return found.page;
    },
    setTeamManagingChannel: ({ caller, params, body }) =>
      teams.setManagingChannel(caller, params.team_id, body),
    deleteTeam: ({ caller, params }) =>
      teams.deleteTeam(caller, params.team_id),
    listTeamMemberCandidates: ({ caller, params, query }) =>
      teams.listTeamMemberCandidates(caller, params.team_id, query),
    addTeamMember: ({ caller, params, body }) =>
      teams.addTeamMember(caller, params.team_id, body),
    removeTeamMember: ({ caller, params }) =>
      teams.removeTeamMember(caller, params.team_id, params.user_id),
    setTeamMemberRole: ({ caller, params, body }) =>
      teams.setTeamMemberRole(caller, params.team_id, params.user_id, body),
    setAgentManagingTeam: ({ caller, params, body }) =>
      managingTeams.set(caller, params.id, body),
    previewAgentManagingTeamChange: ({ caller, params, query }) =>
      managingTeams.preview(caller, params.id, query.team_id),
    getAgentManagingTeamReview: ({ caller, params }) =>
      managingTeams.review(caller, params.id),
    reviewAgentManagingTeamChange: ({ caller, params, body }) =>
      managingTeams.markReviewed(caller, params.id, body),
    listAgentManagers: ({ caller, params }) =>
      agentAdmins.listAgentManagers(caller, params.id),
    listAgentManagerCandidates: ({ caller, params, query }) =>
      agentAdmins.listAgentManagerCandidates(caller, params.id, query),
    addAgentManager: ({ caller, params, body }) =>
      agentAdmins.addAgentManager(caller, params.id, body.user_id),
    removeAgentManager: ({ caller, params }) =>
      agentAdmins.removeAgentManager(caller, params.id, params.user_id),
    listAgentAdditionalTeams: ({ caller, params }) =>
      agentAdmins.listAgentAdditionalTeams(caller, params.id),
    addAgentAdditionalTeam: ({ caller, params, body }) =>
      agentAdmins.addAgentAdditionalTeam(caller, params.id, body.team_id),
    removeAgentAdditionalTeam: ({ caller, params }) =>
      agentAdmins.removeAgentAdditionalTeam(caller, params.id, params.team_id),
    listAgentsWithoutManager: ({ caller }) =>
      agentAdmins.listAgentsWithoutManager(caller),
    assignAgentManager: ({ caller, params, body }) =>
      agentAdmins.assignAgentManager(
        caller,
        params.id,
        body.user_id !== undefined
          ? { kind: "user", id: body.user_id }
          : { kind: "team", id: body.team_id ?? "" },
      ),
    listAssignedAgents: ({ caller }) => agentAdmins.listAssignedAgents(caller),
  });
}
