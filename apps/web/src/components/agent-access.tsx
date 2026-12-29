import { useQuery } from "@tanstack/react-query";
import type { Agent, AuthorizationAction } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { createContext, useContext } from "react";
import { agentQuery } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";

export type AgentAccess = "manage" | "read" | "pending";

const ManagesAgent = createContext(true);

export const ManagesAgentProvider = ManagesAgent.Provider;

export function useManagesAgent(): boolean {
  return useContext(ManagesAgent);
}

const AgentActions = createContext<readonly AuthorizationAction[]>([]);

export const AgentActionsProvider = AgentActions.Provider;

/** Whether the server says the viewer may take `action` on the agent shown. */
export function useAgentAction(action: AuthorizationAction): boolean {
  return useContext(AgentActions).includes(action);
}

/** `useAgentAdmin` read as the access the agent's tabs give. */
export function useAgentAccess(agent: Pick<Agent, "id">): AgentAccess {
  const everywhere = useHasPermission("agent.manage");
  const own = useAgentAdmin(agent, !everywhere);
  if (everywhere) return "manage";
  return own === "admin" ? "manage" : own;
}

/** Whether the viewer manages the agent, as the server answers with it. */
export function useAgentAdmin(
  agent: Pick<Agent, "id">,
  enabled = true,
): "admin" | "read" | "pending" {
  const { client } = useWerft();
  const detail = useQuery({ ...agentQuery(client, agent.id), enabled });
  if (detail.isPending) return "pending";
  return detail.data?.actions?.includes("agent.manage") ? "admin" : "read";
}
