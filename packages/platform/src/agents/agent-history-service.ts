import type {
  ListAgentSettingsHistoryResponse,
  ListAgentVersionsResponse,
  PaginationQuery,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
} from "../access-control/index.ts";

/** Pages of what was saved for an agent, newest first; null for no such agent. */
export interface AgentHistoryStore {
  versions(
    workspaceId: string,
    agentId: string,
    page: PaginationQuery,
  ): Promise<ListAgentVersionsResponse | null>;
  settingsHistory(
    workspaceId: string,
    agentId: string,
    page: PaginationQuery,
  ): Promise<ListAgentSettingsHistoryResponse | null>;
}

/** The older versions and settings an agent's own answer leaves out. */
export function createAgentHistoryService(deps: {
  authorization: AuthorizationPolicy;
  store: AgentHistoryStore;
}) {
  const reader =
    <T>(
      read: (...of: [string, string, PaginationQuery]) => Promise<T | null>,
    ) =>
    async (caller: Caller, agentId: string, page: PaginationQuery) => {
      await requirePermitted(
        deps.authorization,
        caller,
        "agent.settings_read",
        { kind: "agent", id: agentId },
      );
      const found = await read(caller.ownerId, agentId, page);
      if (found === null) throw NOT_FOUND();
      return found;
    };
  return {
    versions: reader(deps.store.versions),
    settingsHistory: reader(deps.store.settingsHistory),
  };
}

export type AgentHistoryService = ReturnType<typeof createAgentHistoryService>;
