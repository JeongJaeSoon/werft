import { useQueries, useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import type {
  AgentListItem,
  GetTeamResponse,
  ListMyTeamsResponse,
  TeamMemberRole,
  TeamView,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Link, Page, Text } from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import {
  agentsQuery,
  myTeamsQuery,
  teamQuery,
  teamsQuery,
} from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";

type MyTeam = ListMyTeamsResponse["items"][number];
type TeamPerson = GetTeamResponse["members"][number];

/** How many of my teams the account menu names; the rest wait on the page. */
export const MENU_TEAMS = 3;

export interface TeamDirectorySearch {
  /** The team picked on the page. */
  readonly team?: string;
}

export function teamDirectorySearch(
  search: Record<string, unknown>,
): TeamDirectorySearch {
  return typeof search.team === "string" && search.team !== ""
    ? { team: search.team }
    : {};
}

/**
 * The work side's team page, read only and the same for every member. Changes
 * are made under 관리 › 구성원, so the managers get the one way there.
 */
export function TeamDirectoryScreen() {
  const { t } = useI18n();
  const managesTeams = useHasPermission("team.manage");
  return (
    <Page
      title={t("teams.directory.title")}
      description={t("teams.directory.intro")}
      actions={
        managesTeams ? (
          <Link asChild underline="always">
            <RouterLink to="/members/teams">
              {t("teams.directory.manage")}
              <ChevronRight aria-hidden="true" className="size-3.5 shrink-0" />
            </RouterLink>
          </Link>
        ) : undefined
      }
    >
      <Text as="p" variant="meta">
        {t("teams.directory.adminNote")}
      </Text>
    </Page>
  );
}

export interface DirectoryTeam {
  readonly id: string;
  readonly name: string;
  readonly memberCount: number;
  /** My role in the team, null when I am not in it. */
  readonly myRole: TeamMemberRole | null;
}

/** My teams first, each part in the order the list came in (by name). */
export function directoryTeams(
  teams: readonly TeamView[],
  mine: readonly MyTeam[],
): DirectoryTeam[] {
  const roles = new Map(mine.map((team) => [team.id, team.role]));
  const rows = teams.map((team) => ({
    id: team.id,
    name: team.name,
    memberCount: team.member_count,
    myRole: roles.get(team.id) ?? null,
  }));
  return [
    ...rows.filter((row) => row.myRole !== null),
    ...rows.filter((row) => row.myRole === null),
  ];
}

/**
 * The agents a team manages, as this page shows them: null for a team that is
 * not mine unless I manage teams. The list may hold another team's agent the
 * reader administers on its own; the page still keeps that team's agents to
 * its people and the admins.
 */
export function teamAgents<A extends Pick<AgentListItem, "managing_team_id">>(
  team: DirectoryTeam,
  agents: readonly A[],
  managesTeams: boolean,
): readonly A[] | null {
  if (team.myRole === null && !managesTeams) return null;
  return agents.filter((agent) => agent.managing_team_id === team.id);
}

/** The team's leads, in the order the team lists its people. */
export function teamLeads(team: GetTeamResponse): readonly TeamPerson[] {
  return team.members.filter((person) => person.role === "lead");
}

/** My teams the account menu names, and how many more the page has. */
export function menuTeams(mine: readonly MyTeam[]): {
  readonly shown: readonly MyTeam[];
  readonly more: number;
} {
  return {
    shown: mine.slice(0, MENU_TEAMS),
    more: Math.max(0, mine.length - MENU_TEAMS),
  };
}

/**
 * Every team with my role in it, each row's leads read from its detail (the
 * list carries none; a row whose detail fails keeps its lead cell empty), and
 * the agents the page may show.
 */
export function useTeamDirectory() {
  const { client } = useWerft();
  const managesTeams = useHasPermission("team.manage");
  const teams = useQuery(teamsQuery(client));
  const mine = useQuery(myTeamsQuery(client));
  const agents = useQuery(agentsQuery(client));
  const rows = directoryTeams(teams.data?.items ?? [], mine.data?.items ?? []);
  const details = useQueries({
    queries: rows.map((row) => teamQuery(client, row.id)),
  });
  const agentItems = agents.data?.items ?? [];
  return {
    teams,
    mine,
    managesTeams,
    rows: rows.map((row, index) => {
      const detail = details[index]?.data as GetTeamResponse | undefined;
      return {
        ...row,
        leads: detail ? teamLeads(detail) : undefined,
        agents: teamAgents(row, agentItems, managesTeams),
      };
    }),
  };
}
