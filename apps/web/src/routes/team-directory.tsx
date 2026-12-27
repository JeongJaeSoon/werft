import { useQuery } from "@tanstack/react-query";
import {
  Link as RouterLink,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import type {
  AgentListItem,
  GetTeamResponse,
  ListMyTeamsResponse,
  TeamListItem,
  TeamMemberRole,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Avatar,
  avatarInitials,
  avatarTone,
  Badge,
  Button,
  DetailLayout,
  DetailPanel,
  DetailPanelRoot,
  Link,
  Page,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  useDetailPanelColumn,
} from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import {
  agentsQuery,
  myTeamsQuery,
  teamQuery,
  teamsQuery,
} from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { AgentStateText } from "../components/agent-state.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { useI18n } from "../i18n/i18n.tsx";

type MyTeam = ListMyTeamsResponse["items"][number];

export const TEAM_ROLE_LABEL = {
  manager: "teams.directory.role.manager",
  member: "teams.directory.role.member",
} as const satisfies Record<TeamMemberRole, string>;

/** How many of my teams the account menu names; the rest wait on the page. */
export const MENU_TEAMS = 3;

export interface TeamDirectorySearch {
  /** The team picked on the page. */
  readonly team?: string | undefined;
}

export function teamDirectorySearch(
  search: Record<string, unknown>,
): TeamDirectorySearch {
  // The key stays when refused: the router keeps a raw value it is not told to
  // overwrite.
  const team =
    typeof search.team === "string" && search.team !== ""
      ? search.team
      : undefined;
  return { team };
}

/**
 * The work side's team page, read only and the same for every member. Changes
 * are made under 관리 › 구성원, so the managers get the one way there.
 */
export function TeamDirectoryScreen() {
  const { t } = useI18n();
  const { teams, mine, agents, managesTeams, rows } = useTeamDirectory();
  const search = useSearch({ from: "/authed/teams" });
  // A team named in the address (from the account menu) opens where there is
  // no column for it; the panel root drops the ask where there is.
  const [open, setOpen] = useState(search.team !== undefined);
  const failed = teams.isError ? teams : mine.isError ? mine : null;
  const [noteBefore, noteAfter] = t("teams.directory.adminNoteManages").split(
    "{place}",
  );
  // Unpicked, the panel shows the first row: my first team when I have one.
  const picked = rows.find((row) => row.id === search.team) ?? rows[0];
  return (
    <Page
      title={t("teams.directory.title")}
      description={t("teams.directory.intro")}
      actions={
        managesTeams ? (
          <Button asChild variant="outline">
            <RouterLink to="/members/teams">
              {t("teams.directory.manage")}
              <ChevronRight aria-hidden="true" />
            </RouterLink>
          </Button>
        ) : undefined
      }
    >
      {failed ? (
        <LoadFailure error={failed.error} onRetry={() => failed.refetch()} />
      ) : (
        <DetailPanelRoot open={open} onOpenChange={setOpen}>
          <DetailLayout>
            <TeamTable
              rows={rows}
              pickedId={picked?.id}
              onPick={() => setOpen(true)}
            />
            <DetailPanel
              label={t("teams.directory.detailLabel")}
              closeLabel={t("teams.directory.close")}
            >
              {picked ? (
                <TeamDetail row={picked} agentsRead={agents} />
              ) : (
                <Text as="p" variant="meta">
                  {teams.isPending || mine.isPending
                    ? null
                    : t("teams.directory.pick")}
                </Text>
              )}
            </DetailPanel>
          </DetailLayout>
        </DetailPanelRoot>
      )}
      <Text as="p" variant="meta">
        {managesTeams ? (
          <>
            {noteBefore}
            <Link asChild underline="always">
              <RouterLink to="/members/teams">
                {t("teams.directory.adminPlace")}
              </RouterLink>
            </Link>
            {noteAfter}
          </>
        ) : (
          <>
            {t("teams.directory.adminNote")}
            {mine.data?.workspace_admins?.length
              ? ` ${t("teams.directory.admins", {
                  names: mine.data.workspace_admins
                    .map(
                      (admin) =>
                        admin.display_name ?? t("teams.directory.noName"),
                    )
                    .join(", "),
                })}`
              : null}
          </>
        )}
      </Text>
    </Page>
  );
}

type Row = ReturnType<typeof useTeamDirectory>["rows"][number];

function TeamTable({
  rows,
  pickedId,
  onPick,
}: {
  readonly rows: readonly Row[];
  readonly pickedId: string | undefined;
  readonly onPick: () => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  // The pick is marked only where the column shows what it holds.
  const column = useDetailPanelColumn();
  const leadNames = (row: Row) =>
    row.leads
      ?.map((lead) => lead.display_name ?? t("teams.directory.noName"))
      .join(", ");
  return (
    <TableContainer label={t("teams.directory.listLabel")}>
      <Table stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={2}>
              {t("teams.column.team")}
            </TableHead>
            <TableHead scope="col" ratio={1.2}>
              {t("teams.directory.column.lead")}
            </TableHead>
            <TableHead scope="col" variant="numeric" ratio={0.8}>
              {t("teams.column.members")}
            </TableHead>
            <TableHead scope="col" variant="numeric" ratio={1}>
              {t("teams.directory.column.agents")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const leads = leadNames(row);
            return (
              <TableRow
                key={row.id}
                aria-current={
                  column && row.id === pickedId ? "true" : undefined
                }
                selected={row.id === pickedId}
                className="cursor-pointer"
                onClick={(event) => {
                  onPick();
                  void navigate({ to: "/teams", search: { team: row.id } });
                  // The sheet hands the keyboard back to what held it.
                  event.currentTarget.querySelector("a")?.focus();
                }}
              >
                <TableCell
                  summary={[
                    leads
                      ? `${t("teams.directory.column.lead")} ${leads}`
                      : null,
                    t("teams.memberCount", { count: row.memberCount }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                >
                  <span className="inline-flex max-w-full items-center gap-2">
                    <RouterLink
                      to="/teams"
                      search={{ team: row.id }}
                      // The link goes there itself, and a new-tab press
                      // must not move this page too.
                      onClick={(event) => {
                        event.stopPropagation();
                        onPick();
                      }}
                      className="truncate font-medium text-foreground"
                    >
                      {row.name}
                    </RouterLink>
                    {row.myRole ? (
                      <Badge>{t("teams.directory.mine")}</Badge>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell>
                  {leads === "" ? (
                    <span className="text-subtle-foreground">
                      {t("teams.directory.noLead")}
                    </span>
                  ) : (
                    leads
                  )}
                </TableCell>
                <TableCell variant="numeric">{row.memberCount}</TableCell>
                <TableCell variant="numeric">
                  {row.agents === undefined ? null : row.agents ? (
                    row.agents.length
                  ) : (
                    <span
                      className="text-subtle-foreground"
                      title={t("teams.directory.agentsHidden")}
                    >
                      <span aria-hidden="true">—</span>
                      <span className="sr-only">
                        {t("teams.directory.agentsHidden")}
                      </span>
                    </span>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function TeamDetail({
  row,
  agentsRead,
}: {
  readonly row: Row;
  readonly agentsRead: ReturnType<typeof useTeamDirectory>["agents"];
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const read = useQuery(teamQuery(client, row.id));
  const detail = read.data as GetTeamResponse | undefined;
  const principal = useMe()?.principal;
  const meId = principal?.kind === "user" ? principal.id : undefined;
  // The public view already leaves out whoever stopped using the workspace.
  // Leads first, each part in the order the team came in.
  const people = detail?.members
    .filter((person) => !("disabled_at" in person && person.disabled_at))
    .sort(
      (a, b) => Number(b.role === "manager") - Number(a.role === "manager"),
    );
  const loading = <Skeleton label={t("status.loading.title")} />;
  const facts = [
    row.myRole
      ? t("teams.directory.myRole", {
          role: t(TEAM_ROLE_LABEL[row.myRole]),
        })
      : null,
    t("teams.memberCount", { count: row.memberCount }),
    row.agents
      ? t("teams.directory.agentCount", { count: row.agents.length })
      : null,
  ].filter((fact) => fact !== null);
  return (
    <div className="grid gap-4">
      <div className="grid gap-1">
        <div className="flex items-center gap-2">
          <h2 className="m-0 min-w-0 font-medium text-body [overflow-wrap:anywhere]">
            {row.name}
          </h2>
          {row.myRole ? <Badge>{t("teams.directory.mine")}</Badge> : null}
        </div>
        <Text as="p" variant="meta">
          {facts.join(" · ")}
        </Text>
      </div>
      <section className="grid gap-1">
        <h3 className="m-0 font-medium text-control">
          {t("teams.column.members")}
          {people ? (
            <span className="text-subtle-foreground tabular-nums">
              {" "}
              {people.length}
            </span>
          ) : null}
        </h3>
        {people ? (
          <ul className="m-0 grid list-none gap-0.5 p-0">
            {people.map((person) => {
              const name = person.display_name ?? t("teams.directory.noName");
              return (
                <li
                  key={person.user_id}
                  className="flex min-h-8 items-center gap-2"
                >
                  <Avatar
                    initials={avatarInitials(name)}
                    tone={avatarTone(person.user_id)}
                    photo={person.photo_url}
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {name}
                    {person.user_id === meId ? (
                      <span className="text-subtle-foreground">
                        {" "}
                        {t("teams.directory.me")}
                      </span>
                    ) : null}
                  </span>
                  {person.role === "manager" ? (
                    <Badge>{t("teams.directory.role.manager")}</Badge>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : read.isError ? (
          <LoadFailure error={read.error} onRetry={() => read.refetch()} />
        ) : (
          loading
        )}
      </section>
      <section className="grid gap-1">
        <h3 className="m-0 font-medium text-control">
          {t("teams.directory.column.agents")}
          {row.agents ? (
            <span className="text-subtle-foreground tabular-nums">
              {" "}
              {row.agents.length}
            </span>
          ) : null}
        </h3>
        {row.agents === null ? (
          <Text as="p" variant="meta">
            {t("teams.directory.agentsHidden")}
          </Text>
        ) : row.agents === undefined ? (
          agentsRead.isError ? (
            <LoadFailure
              error={agentsRead.error}
              onRetry={() => agentsRead.refetch()}
            />
          ) : (
            loading
          )
        ) : row.agents.length === 0 ? (
          <Text as="p" variant="meta">
            {t("teams.directory.agentsNone")}
          </Text>
        ) : (
          <ul className="m-0 grid list-none gap-0.5 p-0">
            {row.agents.map((agent) => (
              <li key={agent.id} className="flex min-h-8 items-center gap-2">
                <Avatar
                  shape="square"
                  initials={avatarInitials(agent.name)}
                  tone={avatarTone(agent.id)}
                />
                <RouterLink
                  to="/agents/$id"
                  params={{ id: agent.id }}
                  className="min-w-0 flex-1 truncate text-foreground"
                >
                  {agent.name}
                </RouterLink>
                <AgentStateText agent={agent} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export interface DirectoryTeam {
  readonly id: string;
  readonly name: string;
  readonly memberCount: number;
  /** My role in the team, null when I am not in it. */
  readonly myRole: TeamMemberRole | null;
  /** Undefined from an api older than the field: not the same as no lead. */
  readonly leads: TeamListItem["leads"];
}

/** My teams first, each part in the order the list came in (by name). */
export function directoryTeams(
  teams: readonly TeamListItem[],
  mine: readonly MyTeam[],
): DirectoryTeam[] {
  const roles = new Map(mine.map((team) => [team.id, team.role]));
  const rows = teams.map((team) => ({
    id: team.id,
    name: team.name,
    memberCount: team.member_count,
    myRole: roles.get(team.id) ?? null,
    leads: team.leads,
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

/** Every team with my role in it, and the agents the page may show. */
export function useTeamDirectory() {
  const { client } = useWerft();
  const managesTeams = useHasPermission("team.manage");
  const teams = useQuery(teamsQuery(client));
  const mine = useQuery(myTeamsQuery(client));
  const agents = useQuery(agentsQuery(client));
  // Held until my teams are read: before that every team would look like
  // someone else's, its agents hidden and the order wrong.
  const rows =
    teams.data && mine.data
      ? directoryTeams(teams.data.items, mine.data.items)
      : [];
  const agentItems = agents.data?.items;
  return {
    teams,
    mine,
    agents,
    managesTeams,
    rows: rows.map((row) => {
      const shown = teamAgents(row, agentItems ?? [], managesTeams);
      return {
        ...row,
        // undefined while the agent list is not read: not the same as none.
        agents: shown && !agentItems ? undefined : shown,
      };
    }),
  };
}
