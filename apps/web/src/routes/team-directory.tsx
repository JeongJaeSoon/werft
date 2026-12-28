import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import type {
  AgentListItem,
  GetTeamResponse,
  ListMyTeamsResponse,
  TeamListItem,
  TeamMemberRole,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { AgentFace } from "@werft-ai/react/components";
import {
  Badge,
  Button,
  DetailLayout,
  DetailPanel,
  DetailPanelRoot,
  Heading,
  Page,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  useDetailPanelColumn,
} from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import {
  agentsQuery,
  myTeamsQuery,
  teamQuery,
  teamsQuery,
} from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { MemberPhoto } from "../components/agent-avatar.tsx";
import {
  AgentStateText,
  RosterStateText,
  rosterState,
} from "../components/agent-state.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { isPlainClick } from "../components/row-link.ts";
import { managerNames, TeamManagers } from "../components/team-managers.tsx";
import { useOpened } from "../components/window-steps.tsx";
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
 * are made under 관리 › 구성원, so whoever may make them gets the way there.
 */
export function TeamDirectoryScreen() {
  const { t } = useI18n();
  const { teams, mine, agents, managesTeams, rows } = useTeamDirectory();
  // A team named in the address (from the account menu) opens where there is
  // no column for it; the panel root drops the ask where there is.
  const opened = useOpened("team", true);
  const failed = teams.isError ? teams : mine.isError ? mine : null;
  // Unpicked, the panel shows the first row: my first team when I have one.
  const picked = rows.find((row) => row.id === opened.id) ?? rows[0];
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
        <DetailPanelRoot
          open={opened.open && picked?.id === opened.id}
          onOpenChange={opened.setOpen}
        >
          <DetailLayout>
            <TeamTable rows={rows} pickedId={picked?.id} onPick={opened.show} />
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
      {managesTeams ? null : (
        <Text as="p" variant="meta">
          {t("teams.directory.adminNote")}
          {mine.data?.owners?.length
            ? ` ${t("teams.directory.admins", {
                names: mine.data.owners
                  .map(
                    (admin) =>
                      admin.display_name ?? t("teams.directory.noName"),
                  )
                  .join(", "),
              })}`
            : null}
        </Text>
      )}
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
  readonly onPick: (id: string) => void;
}) {
  const { t } = useI18n();
  // The pick is marked only where the column shows what it holds.
  const column = useDetailPanelColumn();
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
          {rows.map((row) => (
            <TableRow
              key={row.id}
              aria-current={column && row.id === pickedId ? "true" : undefined}
              selected={row.id === pickedId}
              className="cursor-pointer"
              onClick={(event) => {
                onPick(row.id);
                // The sheet hands the keyboard back to what held it.
                event.currentTarget.querySelector("a")?.focus();
              }}
            >
              <TableCell
                summary={
                  <TableFacts
                    facts={[
                      row.managers?.length ? (
                        <>
                          {t("teams.directory.column.lead")}{" "}
                          <TeamManagers managers={row.managers} />
                        </>
                      ) : null,
                      t("teams.memberCount", { count: row.memberCount }),
                    ]}
                  />
                }
              >
                <span className="inline-flex max-w-full items-center gap-2">
                  <RouterLink
                    to="/teams"
                    search={{ team: row.id }}
                    // A new-tab press must not move this page too.
                    onClick={(event) => {
                      event.stopPropagation();
                      if (!isPlainClick(event)) return;
                      event.preventDefault();
                      onPick(row.id);
                    }}
                    className="truncate font-medium text-foreground max-md:text-link"
                  >
                    {row.name}
                  </RouterLink>
                  {row.myRole ? (
                    <Badge>{t("teams.directory.mine")}</Badge>
                  ) : null}
                </span>
              </TableCell>
              <TableCell title={managerNames(t, row.managers)}>
                <TeamManagers managers={row.managers} />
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
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

/** What a person who may not manage every team may still change on one. */
const TEAM_SETTINGS: ReadonlySet<string> = new Set([
  "team.members.manage",
  "team.channel.manage",
]);

const LINES = "m-0 grid list-none p-0";
const LINE =
  "flex min-h-10 items-center gap-2 border-b text-control last:border-b-0";

function TeamDetail({
  row,
  agentsRead,
}: {
  readonly row: Row;
  readonly agentsRead: ReturnType<typeof useTeamDirectory>["agents"];
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const managesTeams = useHasPermission("team.manage");
  const read = useQuery(teamQuery(client, row.id));
  const detail = read.data as GetTeamResponse | undefined;
  const principal = useMe()?.principal;
  const meId = principal?.kind === "user" ? principal.id : undefined;
  // The public view already leaves out whoever stopped using the workspace.
  // Managers first, each part in the order the team came in.
  const people = detail?.members
    .filter((person) => !("disabled_at" in person && person.disabled_at))
    .sort(
      (a, b) => Number(b.role === "manager") - Number(a.role === "manager"),
    );
  const loading = <Skeleton label={t("status.loading.title")} />;
  return (
    <div className="grid gap-4">
      <div className="grid gap-1">
        <div className="flex items-center gap-2">
          <Heading level={2} className="min-w-0 [overflow-wrap:anywhere]">
            {row.name}
          </Heading>
          {row.myRole ? <Badge>{t("teams.directory.mine")}</Badge> : null}
        </div>
        {row.myRole ? (
          <Text as="p" variant="meta">
            {t("teams.directory.myRole", {
              role: t(TEAM_ROLE_LABEL[row.myRole]),
            })}
          </Text>
        ) : null}
        {/* Whoever manages every team has the page's own button. */}
        {detail?.actions?.some((action) => TEAM_SETTINGS.has(action)) &&
        !managesTeams ? (
          <Button
            asChild
            variant="outline"
            size="sm"
            className="mt-1 justify-self-start"
          >
            <RouterLink to="/members/teams/$teamId" params={{ teamId: row.id }}>
              {t("teams.directory.settings")}
              <ChevronRight aria-hidden="true" />
            </RouterLink>
          </Button>
        ) : null}
      </div>
      <section className="grid gap-1">
        <h3 className="m-0 font-semibold text-control">
          {t("teams.column.members")}
          {people ? (
            <span className="font-normal text-subtle-foreground tabular-nums">
              {" "}
              {people.length}
            </span>
          ) : null}
        </h3>
        {people ? (
          <ul className={LINES}>
            {people.map((person) => {
              const name = person.display_name ?? t("teams.directory.noName");
              return (
                <li key={person.user_id} className={LINE}>
                  <MemberPhoto name={name} photo={person.photo_url} />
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
        <h3 className="m-0 font-semibold text-control">
          {t("teams.directory.column.agents")}
          {row.agents ? (
            <span className="font-normal text-subtle-foreground tabular-nums">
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
          <ul className={LINES}>
            {row.agents.map((agent) => (
              <li key={agent.id} className={LINE}>
                <AgentFace agent={agent} />
                <RouterLink
                  to="/agents/$id"
                  params={{ id: agent.id }}
                  className="min-w-0 flex-1 truncate text-foreground max-md:py-2.5"
                >
                  {agent.name}
                </RouterLink>
                {/* What an agent that is on is at, where the list knows it. */}
                {agent.activation === "active" && agent.summary ? (
                  <RosterStateText state={rosterState(agent)} />
                ) : (
                  <AgentStateText agent={agent} />
                )}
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
  /** Undefined from an api older than the field: not the same as no manager. */
  readonly managers: TeamListItem["managers"];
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
    managers: team.managers,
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
