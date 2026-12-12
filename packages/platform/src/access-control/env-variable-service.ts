import type { DeleteEnvVariableResponse } from "@werft-ai/contracts";
import { ifMatchOf } from "./if-match.ts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import type {
  EnvVariableScope,
  EnvVariableStore,
} from "./ports/env-variable-store.ts";
import { requirePermitted } from "./require-permitted.ts";
import { NOT_FOUND, SessionServiceError } from "./service-errors.ts";

// User variables are retired and only a delete is left: it clears a value that
// leaked while the table stays. Workspace admins delete the workspace's own;
// an agent's admins and workspace admins delete that agent's. Never an API
// key: both actions sit in MANAGEMENT_ROLES, which the policy holds to people.
// No message or detail below carries a value.

const mismatch = (current: number | null) =>
  new SessionServiceError(
    "VERSION_MISMATCH",
    "The variable changed since it was read; read it again",
    undefined,
    { current_version: current },
  );

export function createEnvVariableService(deps: {
  authorization: AuthorizationPolicy;
  store: EnvVariableStore;
}) {
  const { authorization, store } = deps;

  async function remove(
    caller: Caller,
    scope: EnvVariableScope,
    name: string,
    ifMatch: string | undefined,
  ): Promise<DeleteEnvVariableResponse> {
    const version = ifMatchOf(ifMatch);
    const result = await store.delete({
      principal: caller,
      scope,
      name,
      ifMatch: version,
    });
    switch (result.outcome) {
      case "deleted":
        return {
          affected_agents: result.affectedAgents,
          open_sessions: result.openSessions,
        };
      case "version_mismatch":
        throw mismatch(result.current);
      default:
        throw NOT_FOUND();
    }
  }

  return {
    async deleteWorkspace(
      caller: Caller,
      name: string,
      ifMatch: string | undefined,
    ): Promise<DeleteEnvVariableResponse> {
      await requirePermitted(
        authorization,
        caller,
        "variable.workspace.manage",
        {
          kind: "workspace",
          id: caller.ownerId,
        },
      );
      return remove(
        caller,
        { workspaceId: caller.ownerId, agentId: null },
        name,
        ifMatch,
      );
    },

    // The path takes any UUID case, and stored ids are lower case.
    async deleteAgent(
      caller: Caller,
      pathAgentId: string,
      name: string,
      ifMatch: string | undefined,
    ): Promise<DeleteEnvVariableResponse> {
      const agentId = pathAgentId.toLowerCase();
      await requirePermitted(authorization, caller, "variable.agent.manage", {
        kind: "agent",
        id: agentId,
      });
      return remove(
        caller,
        { workspaceId: caller.ownerId, agentId },
        name,
        ifMatch,
      );
    },
  };
}

export type EnvVariableService = ReturnType<typeof createEnvVariableService>;
