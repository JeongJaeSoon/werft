import type { AgentService } from "../agents/agent-service.ts";

/**
 * The service called as a screen that just read the agent calls it: a card or
 * connection goes with the revisions the agent has now.
 */
export const savesWhatItSees = (service: AgentService): AgentService => ({
  ...service,
  async updateAgent(caller, agentId, request) {
    if (request.card === undefined && request.connection_id === undefined)
      return service.updateAgent(caller, agentId, request);
    // Whoever may not read it is refused by the save itself.
    const seen = await service.getAgent(caller, agentId).catch(() => null);
    return service.updateAgent(caller, agentId, {
      ...(seen && {
        expected_revisions: {
          behavior_revision: seen.behavior_revision,
          activation_revision: seen.agent.activation_revision,
        },
      }),
      ...request,
    });
  },
});
