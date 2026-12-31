import { useInfiniteQuery, useQueries, useQuery } from "@tanstack/react-query";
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
  EmptyState,
  FilterBar,
  Heading,
  Page,
  SearchInput,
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
import { useRef, useState } from "react";
import {
  agentsQuery,
  myTeamsQuery,
  teamPagesQuery,
  teamQuery,
} from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { MemberPhoto } from "../components/agent-avatar.tsx";
import {
  AgentStateText,
  RosterStateText,
  rosterState,
} from "../components/agent-state.tsx";
import {
  CursorListFailure,
  ListFrame,
  ListPagination,
  useCursorPage,
  useListFrom,
} from "../components/list-pages.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { isPlainClick } from "../components/row-link.ts";
import { SEARCH_MAX, useSearchTerm } from "../components/search-term.ts";
import { managerNames, TeamManagers } from "../components/team-managers.tsx";
import { useOpened } from "../components/window-steps.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { TeamCreateButton } from "./team-create-dialog.tsx";

type MyTeam = ListMyTeamsResponse["items"][number];

export const TEAM_ROLE_LABEL = {
  manager: "role.teamManager",
  member: "role.teamMember",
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
 * Every team, the same page for every member: who may change a team opens its
 * settings from here, and who may make one has the head's button.
 */
export function TeamDirectoryScreen() {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  // A team named in the address (from the account menu) opens where there is
  // no column for it; the panel root drops the ask where there is.
  const opened = useOpened("team", true);
  const { teams, listed, above, mine, agents, managesTeams, rows, named } =
    useTeamDirectory(useSearchTerm(query), opened.id);
  const failed = mine.isError
    ? mine
    : teams.isError && listed.items.length === 0
      ? teams
      : null;
  // Unpicked, the panel shows the first row: my first team when I have one.
  const picked = named ?? rows[0];
  const find = (next: string) => {
    setQuery(next);
    if (listed.start > 1) listed.goTo(1, { replace: true });
  };
  const none = teams.isSuccess && mine.isSuccess && rows.length === 0;
  return (
    <Page
      title={t("menu.teams")}
      description={t("teams.directory.intro")}
      actions={managesTeams ? <TeamCreateButton /> : undefined}
    >
      {failed ? (
        <LoadFailure error={failed.error} onRetry={() => failed.refetch()} />
      ) : none && query.trim() === "" && !listed.busy ? (
        <EmptyState framed title={t("teams.empty")} />
      ) : (
        <DetailPanelRoot
          open={opened.open && picked?.id === opened.id}
          onOpenChange={opened.setOpen}
        >
          <DetailLayout>
            <div className="flex min-w-0 flex-col gap-4">
              <FilterBar>
                <SearchInput
                  ref={search}
                  type="search"
                  aria-label={t("teams.listSearch")}
                  placeholder={t("teams.listSearch")}
                  maxLength={SEARCH_MAX}
                  value={query}
                  onChange={(event) => find(event.target.value)}
                />
              </FilterBar>
              {none && !listed.busy ? (
                <EmptyState
                  framed
                  title={t("teams.listNoMatch")}
                  description={t("teams.listNoMatchHint")}
                  action={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        find("");
                        search.current?.focus();
                      }}
                    >
                      {t("members.clearSearch")}
                    </Button>
                  }
                />
              ) : (
                <ListFrame list={listed}>
                  {rows.length > 0 ? (
                    <TeamTable
                      rows={rows}
                      pickedId={picked?.id}
                      onPick={opened.show}
                    />
                  ) : (
                    <Skeleton lines={3} label={t("status.loading.title")} />
                  )}
                  <CursorListFailure list={teams} />
                  <ListPagination list={listed} above={above} />
                </ListFrame>
              )}
            </div>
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
      {managesTeams ? (
        <Text as="p" variant="meta">
          {t("teams.membersHint")}
        </Text>
      ) : (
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
      <Table stackOnPhone aria-label={t("teams.directory.listLabel")}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={2}>
              {t("teams.column.team")}
            </TableHead>
            <TableHead scope="col" ratio={1.2}>
              {t("role.teamManager")}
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
                          {t("role.teamManager")}{" "}
                          <TeamManagers managers={row.managers} />
                        </>
                      ) : null,
                      row.memberCount === undefined
                        ? null
                        : t("teams.memberCount", { count: row.memberCount }),
                      row.agents
                        ? t("teams.directory.agentCount", {
                            count: row.agents.length,
                          })
                        : null,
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
                    className="truncate font-medium text-foreground as-rows:text-link"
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
    .sort((a, b) => Number(manages(b)) - Number(manages(a)));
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
        {managesTeams ||
        detail?.actions?.some((action) => TEAM_SETTINGS.has(action)) ? (
          <Button
            asChild
            variant="outline"
            size="sm"
            className="mt-1 justify-self-start"
          >
            <RouterLink to="/teams/$teamId" params={{ teamId: row.id }}>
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
                  {manages(person) ? (
                    <Badge>{t("role.teamManager")}</Badge>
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
  /** Undefined until it is read. */
  readonly memberCount: number | undefined;
  /** My role in the team, null when I am not in it. */
  readonly myRole: TeamMemberRole | null;
  /** Undefined until read, and from an api older than the field: not the same as no manager. */
  readonly managers: TeamListItem["managers"];
}

/** What a row says of a team. */
type TeamFacts = Pick<
  TeamListItem,
  "id" | "name" | "member_count" | "managers"
>;

const manages = (person: GetTeamResponse["members"][number]) =>
  person.role === "manager";

function factsOf({
  id,
  name,
  member_count,
  members,
}: GetTeamResponse): TeamFacts {
  return {
    id,
    name,
    member_count,
    managers: members.filter(
      (person) =>
        manages(person) && !("disabled_at" in person && person.disabled_at),
    ),
  };
}

/**
 * The agents a team manages, as this page shows them, archived ones left out as
 * the server does when it decides whether a team may be deleted: null for a
 * team that is not mine unless I manage teams. The list may hold another team's
 * agent the reader administers on its own; the page still keeps that team's
 * agents to its people and the owners.
 */
export function teamAgents<
  A extends Pick<AgentListItem, "managing_team_id" | "status">,
>(
  team: DirectoryTeam,
  agents: readonly A[],
  managesTeams: boolean,
): readonly A[] | null {
  if (team.myRole === null && !managesTeams) return null;
  return agents.filter(
    (agent) =>
      agent.managing_team_id === team.id && agent.status !== "archived",
  );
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
 * One page of the teams by name, with my role in each and the agents the page
 * may show. Unless a name is searched for, my teams stand above the first page
 * and are on no page of the rest. `openId` is the team the panel holds, on the
 * page shown or not.
 */
function useTeamDirectory(q: string | undefined, openId: string | undefined) {
  const { client } = useWerft();
  const managesTeams = useHasPermission("team.manage");
  const teams = useInfiniteQuery(teamPagesQuery(client, q));
  const mine = useQuery(myTeamsQuery(client));
  const agents = useQuery(agentsQuery(client));
  const [from, goTo] = useListFrom();
  const roles = new Map(mine.data?.items.map((team) => [team.id, team.role]));
  const apart = q === undefined;
  const total = teams.data?.pages.at(-1)?.total;
  const listed = useCursorPage({
    list: teams,
    from,
    goTo,
    total: total !== undefined && apart ? total - roles.size : total,
    keep: (team) => !apart || !roles.has(team.id),
    stale: mine.isPending,
  });

  const read = new Map<string, TeamFacts>(
    teams.data?.pages.flatMap((page) =>
      page.items.map((team) => [team.id, team] as const),
    ),
  );
  const first = apart && listed.start === 1 ? (mine.data?.items ?? []) : [];
  // Mine come with a name and a role alone; what no page read so far says of
  // one, its own answer does.
  const unread = [
    ...new Set([...first.map(({ id }) => id), ...(openId ? [openId] : [])]),
  ].filter((id) => !read.has(id));
  const answers = useQueries({
    queries: unread.map((id) => ({
      ...teamQuery(client, id),
      enabled: teams.isSuccess,
    })),
  });
  for (const { data } of answers)
    if (data) read.set(data.id, factsOf(data as GetTeamResponse));

  const agentItems = agents.data?.items;
  const rowOf = ({ id, name }: Pick<TeamFacts, "id" | "name">) => {
    const row: DirectoryTeam = {
      id,
      name,
      memberCount: read.get(id)?.member_count,
      myRole: roles.get(id) ?? null,
      managers: read.get(id)?.managers,
    };
    const shown = teamAgents(row, agentItems ?? [], managesTeams);
    return {
      ...row,
      // undefined while the agent list is not read: not the same as none.
      agents: shown && !agentItems ? undefined : shown,
    };
  };
  // Held until my teams are read: before that every team would look like
  // someone else's, its agents hidden and the order wrong.
  const rows =
    teams.data && mine.data ? [...first, ...listed.items].map(rowOf) : [];
  const open = openId && mine.data ? read.get(openId) : undefined;
  return {
    teams,
    listed,
    /** My teams that are on no page, counted with the rest. */
    above: apart ? roles.size : 0,
    mine,
    agents,
    managesTeams,
    rows,
    named: rows.find((row) => row.id === openId) ?? (open && rowOf(open)),
  };
}
