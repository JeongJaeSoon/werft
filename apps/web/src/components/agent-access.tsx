import { useQuery } from "@tanstack/react-query";
import type { Agent } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { createContext, useContext } from "react";
import { agentAdminsQuery, myTeamsQuery } from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";

export type AgentAccess = "manage" | "read" | "pending";

const ManagesAgent = createContext(true);

export const ManagesAgentProvider = ManagesAgent.Provider;

export function useManagesAgent(): boolean {
  return useContext(ManagesAgent);
}

const AdministersAgent = createContext(false);

export const AdministersAgentProvider = AdministersAgent.Provider;

/**
 * Whether the viewer is one of the agent's own managers. A workspace owner
 * manages every agent but is one only by the same rule as anyone, and
 * only an agent's managers approve its private channels.
 */
export function useAdministersAgent(): boolean {
  return useContext(AdministersAgent);
}

/** `useAgentAdmin` read as the access the agent's tabs give. */
export function useAgentAccess(agent: Agent): AgentAccess {
  const everywhere = useHasPermission("agent.manage");
  const own = useAgentAdmin(agent, !everywhere);
  if (everywhere) return "manage";
  return own === "admin" ? "manage" : own;
}

/**
 * The server's agent-admin rule read from what the viewer may read: a manager
 * row naming them, an additional team they are in, or the managing team. The
 * holding team's members are not owners there; the server refuses their
 * writes, which the page shows as any refusal.
 */
export function useAgentAdmin(
  agent: Pick<Agent, "id" | "managing_team_id">,
  enabled = true,
): "admin" | "read" | "pending" {
  const { client } = useWerft();
  const me = useMe()?.user?.id;
  const admins = useQuery({ ...agentAdminsQuery(client, agent.id), enabled });
  const mine = useQuery({ ...myTeamsQuery(client), enabled });
  if (me === undefined) return "pending";
  // Each ground stands alone, so one read failing does not hide another
  // that already shows the viewer manages.
  const roles = mine.data
    ? new Map(mine.data.items.map((team) => [team.id, team.role]))
    : undefined;
  const manages =
    admins.data?.users.some((user) => user.user_id === me) ||
    (roles !== undefined &&
      admins.data?.teams.some((team) => roles.has(team.team_id))) ||
    roles?.has(agent.managing_team_id);
  if (manages) return "admin";
  // One read failing settles nothing while the other may still show it.
  return admins.isPending || mine.isPending ? "pending" : "read";
}
