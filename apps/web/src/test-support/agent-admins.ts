import type {
  AgentAdditionalTeamsView,
  AgentDetail,
  AgentManagersView,
} from "@werft-ai/contracts";
import { json } from "./fake-api.ts";

/** What an agent's manager may do on it, of the actions a screen asks for. */
export const MANAGER_ACTIONS = [
  "agent.manage",
  "agent.managers.manage",
  "agent.emergency_stop",
  "agent.emergency_resume",
  "binding.approve",
  "binding.manage",
  "routine.manage",
  "routine.pause",
  "api_key.manage",
  "achievement.review",
  "usage.agent_read",
] as const satisfies AgentDetail["actions"];

/** The agents the viewer manages, as the server answers them. */
export const assignedAgents = (agents: readonly object[]) =>
  json(200, {
    items: agents.map((agent) => ({ ...agent, actions: MANAGER_ACTIONS })),
  });

/** Everyone who manages an agent, as a test holds them: the API answers by halves. */
export interface AgentAdminsHeld {
  readonly users: AgentManagersView["managers"];
  readonly teams: AgentAdditionalTeamsView["additional_teams"];
  readonly managing_team?: AgentAdditionalTeamsView["managing_team"];
}

export const managersOf = ({ users }: AgentAdminsHeld): AgentManagersView => ({
  managers: users,
});

export const additionalTeamsOf = ({
  teams,
  managing_team = {
    team_id: "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9bff",
    name: "재무",
    manager_names: [],
  },
}: AgentAdminsHeld): AgentAdditionalTeamsView => ({
  managing_team,
  additional_teams: teams,
});

/** Both reads of who manages the agent at `path`, or one answer to both. */
export const agentAdminReads = (
  path: string,
  read: () => AgentAdminsHeld | Response,
) => {
  const half = (of: (held: AgentAdminsHeld) => unknown) => () => {
    const held = read();
    return held instanceof Response ? held : json(200, of(held));
  };
  return {
    [`GET ${path}/managers`]: half(managersOf),
    [`GET ${path}/additional-teams`]: half(additionalTeamsOf),
  };
};
