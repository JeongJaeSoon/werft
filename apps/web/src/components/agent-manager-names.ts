import { useQuery } from "@tanstack/react-query";
import type {
  AgentAdditionalTeamsView,
  AgentManagersView,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  agentAdditionalTeamsQuery,
  agentManagersQuery,
} from "../api/queries.ts";
import { useI18n } from "../i18n/i18n.tsx";
import { adminNames } from "./budget-zero.tsx";

const SHOWN = 5;

/** Who manages the agent, the managing team's people first; null is a person without a name. */
function managersOf(
  { managers }: AgentManagersView,
  { managing_team, additional_teams }: AgentAdditionalTeamsView,
): (string | null)[] {
  const named = [
    ...managing_team.manager_names,
    ...managers.map((user) => user.display_name ?? user.email ?? null),
    ...additional_teams.flatMap((team) => team.manager_names),
  ];
  return [...new Set(named)];
}

/** The people who manage the agent, five by name and the rest counted; none when not known. */
export function useAgentManagers(agentId: string): {
  readonly people: readonly {
    readonly name: string;
    readonly photo: string | undefined;
  }[];
  readonly more: number;
} {
  const { client } = useWerft();
  const people = useQuery(agentManagersQuery(client, agentId)).data;
  const teams = useQuery(agentAdditionalTeamsQuery(client, agentId)).data;
  if (!people || !teams) return { people: [], more: 0 };
  const managers = managersOf(people, teams);
  const names = managers.filter((name) => name !== null).slice(0, SHOWN);
  return {
    people: names.map((name) => ({
      name,
      // A team's people come by name alone, and a namesake has another face.
      photo: teams.managing_team.manager_names.includes(name)
        ? undefined
        : (people.managers.find(
            (user) => (user.display_name ?? user.email) === name,
          )?.photo_url ?? undefined),
    })),
    more: managers.length - names.length,
  };
}

/** `useAgentManagers` in one line of text; "" when none is known. */
export function useAgentManagerNames(agentId: string): string {
  const { t, locale } = useI18n();
  const { people, more } = useAgentManagers(agentId);
  return adminNames(t, locale, {
    owners: people.map(({ name }) => name),
    more_owners: more,
  });
}
