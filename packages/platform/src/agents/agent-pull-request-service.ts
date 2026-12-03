import {
  type AgentPullRequestResponse,
  DEFAULT_AGENT_PULL_REQUEST_SETTINGS,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
} from "../access-control/index.ts";
import type { AgentStore } from "./ports/agent-store.ts";

/**
 * An agent's pull request settings are retired. The read answers as never
 * saved, to those who could read them, until the route is removed.
 */
export function createAgentPullRequestService(deps: {
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
}) {
  return {
    async get(
      caller: Caller,
      agentId: string,
    ): Promise<AgentPullRequestResponse> {
      await requirePermitted(
        deps.authorization,
        caller,
        "agent.settings_read",
        { kind: "agent", id: agentId },
      );
      if ((await deps.agents.get(caller.ownerId, agentId)) === null) {
        throw NOT_FOUND();
      }
      return {
        pull_request: DEFAULT_AGENT_PULL_REQUEST_SETTINGS,
        pull_request_revision: 0,
      };
    },
  };
}

export type AgentPullRequestService = ReturnType<
  typeof createAgentPullRequestService
>;
