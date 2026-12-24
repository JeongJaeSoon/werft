import { useQuery } from "@tanstack/react-query";
import type { AgentAdminsView } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { agentAdminsQuery } from "../api/queries.ts";
import { useI18n } from "../i18n/i18n.tsx";
import { adminNames } from "./budget-zero.tsx";

const SHOWN = 5;

/** Who manages the agent, the managing team's people first; null is a person without a name. */
function managersOf(admins: AgentAdminsView): (string | null)[] {
  const named = [
    ...(admins.managing_team?.member_names ?? []),
    ...admins.users.map((user) => user.display_name ?? user.email),
    ...admins.teams.flatMap((team) => team.member_names ?? []),
  ];
  return [...new Set(named)];
}

/** The people who manage the agent, five by name and the rest counted; "" when none is known. */
export function useAgentManagerNames(agentId: string): string {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const admins = useQuery(agentAdminsQuery(client, agentId)).data;
  if (!admins) return "";
  const managers = managersOf(admins);
  const names = managers.filter((name) => name !== null).slice(0, SHOWN);
  return adminNames(t, locale, {
    admins: names,
    more_admins: managers.length - names.length,
  });
}
