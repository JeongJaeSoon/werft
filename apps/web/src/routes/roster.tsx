import { useQuery } from "@tanstack/react-query";
import {
  Link as RouterLink,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type { AgentListItem, ListSessionsResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  OPERATIONS_MESSAGES,
  shortSessionId,
  statusDot,
} from "@werft-ai/react/components";
import {
  Badge,
  Button,
  DetailLayout,
  DetailPanel,
  DetailPanelRoot,
  DisabledReason,
  EmptyState,
  Heading,
  KeyValueList,
  LinkTab,
  LinkTabs,
  Page,
  Skeleton,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { type MouseEvent, type ReactNode, useState } from "react";
import {
  administeredAgentsQuery,
  agentsQuery,
  scopedKey,
} from "../api/queries.ts";
import { useRole } from "../auth/guard.tsx";
import { AgentTile } from "../components/agent-avatar.tsx";
import { AgentLastChange } from "../components/agent-columns.tsx";
import { listedAgentState } from "../components/agent-state.tsx";
import { BudgetZeroBanner } from "../components/budget-zero.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { sessionStatusLabel } from "../components/work-nav.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { emergencyStopLine } from "./agent-detail/emergency-stop.tsx";
import { dmOn } from "./dm-state.ts";

/** What the roster says of an agent: the answer waits on a person, it works, it rests, it has no budget, or a stop holds it. */
export type RosterState = "wait" | "run" | "idle" | "budget" | "stop";
export type RosterTab = RosterState | "managed";

const STATES = [
  "wait",
  "run",
  "idle",
  "budget",
  "stop",
] as const satisfies RosterState[];
const TAB_VALUES: readonly string[] = [...STATES, "managed"];

/** Where the roster lists its recent sessions from: the five newest. */
export const RECENT_SESSIONS = 5;

export interface RosterSearch {
  readonly tab?: RosterTab;
}

export function rosterSearch(search: Record<string, unknown>): RosterSearch {
  return typeof search.tab === "string" && TAB_VALUES.includes(search.tab)
    ? { tab: search.tab as RosterTab }
    : {};
}

/** An emergency stop, then a budget of 0, holds the agent whatever else it does; then a request waiting on a person, then work in flight. */
export function rosterState(agent: AgentListItem): RosterState {
  const listed = listedAgentState(agent);
  if (listed === "emergencyStopped") return "stop";
  if (listed === "awaitingBudget") return "budget";
  if ((agent.summary?.needs_input_count ?? 0) > 0) return "wait";
  return (agent.summary?.running_count ?? 0) > 0 ? "run" : "idle";
}

/** The agents the roster lists: switched on, or held by a stop; never one that was not released. */
export function rosterAgents(agents: readonly AgentListItem[]) {
  return agents
    .filter(
      (agent) =>
        agent.activation === "active" ||
        listedAgentState(agent) === "emergencyStopped",
    )
    .map((agent, at) => ({ agent, at, state: rosterState(agent) }))
    .sort(
      (a, b) =>
        STATES.indexOf(a.state) - STATES.indexOf(b.state) || a.at - b.at,
    )
    .map(({ agent }) => agent);
}

/** The sessions that are open now: those waiting on an answer and those working. */
const activeSessions = (agent: AgentListItem) =>
  (agent.summary?.needs_input_count ?? 0) + (agent.summary?.running_count ?? 0);

const STATE_TEXT = {
  wait: "sessions.status.needs_input",
  run: "roster.status.run",
  idle: "sessions.status.idle",
  budget: "budgetZero.state",
  stop: "agent.estop.status",
} as const satisfies Record<RosterState, MessageKey>;

const STATE_DOT = {
  wait: "wait",
  run: "run",
  idle: "idle",
  budget: "wait",
  stop: "failed",
} as const;

function State({ state }: { readonly state: RosterState }) {
  const { t } = useI18n();
  return (
    <StatusText status={STATE_DOT[state]} data-state={state}>
      {t(STATE_TEXT[state])}
    </StatusText>
  );
}

/*
 * The design's tab row: tabs 38px tall with 2px beside the label and 20px
 * between them, the line over the list's own border. LinkTab brings 36px, 8px
 * and 4px; these classes name the same variants LinkTab's own classes use, so
 * they replace them.
 */
const TABS_CLASS = "[&_ul]:gap-5";
const TAB_CLASS = [
  "-mb-px gap-1.5",
  "group-data-[variant=line]/tabs-list:h-9.5",
  "group-data-[variant=line]/tabs-list:px-0.5",
  "group-data-[orientation=horizontal]/tabs:after:inset-x-0",
  "group-data-[orientation=horizontal]/tabs:after:bottom-0",
].join(" ");

/** The intro the console already shows: the card's role, else the description. */
const aboutOf = (agent: AgentListItem) =>
  agent.summary?.version.role ?? agent.description ?? null;

export function RosterScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate();
  const tab = rosterSearch(useSearch({ from: "/authed/dm" })).tab ?? "all";
  const member = useRole() === "member";
  const agents = useQuery(agentsQuery(client));
  const administered = useQuery({
    ...administeredAgentsQuery(client),
    enabled: member,
  });
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const listed = rosterAgents(agents.data?.items ?? []);
  const managed = new Set(
    member ? (administered.data?.items ?? []).map((item) => item.id) : [],
  );
  const inTab = (agent: AgentListItem, which: RosterTab | "all") =>
    which === "all"
      ? true
      : which === "managed"
        ? managed.has(agent.id)
        : rosterState(agent) === which;
  const count = (which: RosterTab | "all") =>
    listed.filter((agent) => inTab(agent, which)).length;
  const rows = listed.filter((agent) => inTab(agent, tab));
  const picked = rows.find((agent) => agent.id === pickedId) ?? rows[0];
  const tabs: readonly RosterTab[] = member ? [...STATES, "managed"] : STATES;

  return (
    <Page title={t("shell.group.agents")} description={t("roster.description")}>
      {agents.isPending ||
      (member && tab === "managed" && administered.isPending) ? (
        <Skeleton lines={3} label={t("status.loading.title")} />
      ) : agents.isError ? (
        <LoadFailure
          error={agents.error}
          onRetry={() => void agents.refetch()}
        />
      ) : (
        <DetailPanelRoot open={open} onOpenChange={setOpen}>
          <DetailLayout>
            <div className="flex min-w-0 flex-col gap-4 md:gap-6">
              <LinkTabs aria-label={t("roster.tabs")} className={TABS_CLASS}>
                <RosterTabLink
                  tab="all"
                  current={tab === "all"}
                  count={listed.length}
                  navigate={navigate}
                />
                {tabs.map((each) =>
                  count(each) > 0 ? (
                    <RosterTabLink
                      key={each}
                      tab={each}
                      current={tab === each}
                      count={count(each)}
                      navigate={navigate}
                    />
                  ) : null,
                )}
              </LinkTabs>
              {rows.length === 0 ? (
                <EmptyState
                  size="sm"
                  title={t(
                    listed.length === 0 ? "roster.empty" : "roster.emptyTab",
                  )}
                />
              ) : (
                <RosterTable
                  rows={rows}
                  picked={picked?.id}
                  managed={managed}
                  member={member}
                  onPick={(id) => {
                    setPickedId(id);
                    setOpen(true);
                  }}
                />
              )}
            </div>
            <DetailPanel
              label={t("roster.panel")}
              closeLabel={t("roster.panelClose")}
            >
              {picked ? (
                <AgentPanel
                  key={picked.id}
                  agent={picked}
                  manager={managed.has(picked.id)}
                />
              ) : null}
            </DetailPanel>
          </DetailLayout>
        </DetailPanelRoot>
      )}
    </Page>
  );
}

function RosterTabLink({
  tab,
  current,
  count,
  navigate,
}: {
  readonly tab: RosterTab | "all";
  readonly current: boolean;
  readonly count: number;
  readonly navigate: ReturnType<typeof useNavigate>;
}) {
  const { t } = useI18n();
  const label =
    tab === "all"
      ? t("roster.tab.all")
      : tab === "managed"
        ? t("roster.tab.managed")
        : t(STATE_TEXT[tab]);
  return (
    <LinkTab asChild current={current} count={count} className={TAB_CLASS}>
      {/* The address keeps the tab, so a reload or a shared link shows it. */}
      <RouterLink
        to="/dm"
        search={tab === "all" ? {} : { tab }}
        activeOptions={{ exact: true, includeSearch: true }}
        onClick={(event) => {
          if (isPlainClick(event)) {
            event.preventDefault();
            void navigate({ to: "/dm", search: tab === "all" ? {} : { tab } });
          }
        }}
      >
        {label}
      </RouterLink>
    </LinkTab>
  );
}

const isPlainClick = (event: MouseEvent) =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

function RosterTable({
  rows,
  picked,
  managed,
  member,
  onPick,
}: {
  readonly rows: readonly AgentListItem[];
  readonly picked: string | undefined;
  readonly managed: ReadonlySet<string>;
  readonly member: boolean;
  readonly onPick: (id: string) => void;
}) {
  const { t } = useI18n();
  // A member's name cell also holds the manager mark, so its intro leaves the table.
  return (
    <TableContainer label={t("roster.table")}>
      <Table stackOnPhone={true}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={member ? 3 : 2}>
              {t("roster.column.agent")}
            </TableHead>
            {member ? null : (
              <TableHead scope="col" ratio={3}>
                {t("roster.column.about")}
              </TableHead>
            )}
            <TableHead scope="col" variant="nowrap" ratio={member ? 1 : 0.8}>
              {t("roster.column.status")}
            </TableHead>
            <TableHead scope="col" variant="numeric" ratio={member ? 0.8 : 0.6}>
              {t("roster.column.active")}
            </TableHead>
            <TableHead scope="col" ratio={1}>
              {t("roster.column.team")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((agent) => (
            <RosterRow
              key={agent.id}
              agent={agent}
              picked={agent.id === picked}
              manager={managed.has(agent.id)}
              member={member}
              onPick={onPick}
            />
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function RosterRow({
  agent,
  picked,
  manager,
  member,
  onPick,
}: {
  readonly agent: AgentListItem;
  readonly picked: boolean;
  readonly manager: boolean;
  readonly member: boolean;
  readonly onPick: (id: string) => void;
}) {
  const { t } = useI18n();
  const state = rosterState(agent);
  const off = !dmOn(agent);
  const about = aboutOf(agent);
  return (
    <TableRow
      aria-selected={picked}
      data-picked={picked || undefined}
      data-dm={off ? "off" : "on"}
      className="cursor-pointer md:data-[picked]:bg-active"
      onClick={(event) => {
        // The name's link is what a keyboard reaches; a click anywhere on the
        // row picks the same way and leaves focus there, so a closed sheet
        // gives it back to this row.
        if ((event.target as HTMLElement).closest("a, button")) return;
        event.currentTarget
          .querySelector<HTMLElement>("a")
          ?.focus({ preventScroll: true });
        onPick(agent.id);
      }}
    >
      <TableCell
        summary={
          <>
            <State state={state} />
            {about ? (
              <>
                <span aria-hidden="true" className="mx-1.5">
                  ·
                </span>
                {about}
              </>
            ) : null}
          </>
        }
      >
        <span className="flex min-w-0 items-center gap-2">
          <AgentTile name={agent.name} />
          {/* The row is picked, not opened: the conversation opens from the
              details. The link still holds its address. */}
          <RouterLink
            to="/dm/$agentId"
            params={{ agentId: agent.id }}
            title={agent.name}
            className={
              // The padding the margin takes back makes the link a 24px target
              // without making the row taller.
              off
                ? "-my-1 min-w-0 truncate py-1 font-medium text-muted-foreground no-underline"
                : "-my-1 min-w-0 truncate py-1 font-medium text-foreground no-underline"
            }
            onClick={(event) => {
              if (!isPlainClick(event)) return;
              event.preventDefault();
              onPick(agent.id);
            }}
          >
            {agent.name}
          </RouterLink>
          {off ? (
            <Text as="span" variant="meta" className="shrink-0">
              {t("roster.dmOff")}
            </Text>
          ) : null}
          {member && manager ? (
            <Badge variant="gray" data-slot="manager-tag" className="shrink-0">
              {t("roster.manager")}
            </Badge>
          ) : null}
        </span>
      </TableCell>
      {member ? null : (
        <TableCell className="text-subtle-foreground">{about}</TableCell>
      )}
      <TableCell variant="nowrap">
        <State state={state} />
      </TableCell>
      <TableCell variant="numeric">{activeSessions(agent)}</TableCell>
      <TableCell>{agent.managing_team_name}</TableCell>
    </TableRow>
  );
}

function AgentPanel({
  agent,
  manager,
}: {
  readonly agent: AgentListItem;
  readonly manager: boolean;
}) {
  const { t, locale } = useI18n();
  const state = rosterState(agent);
  const about = aboutOf(agent);
  const summary = agent.summary;
  const stop = agent.emergency_stop;
  const member = useRole() === "member";
  const format = OPERATIONS_MESSAGES[locale].format;
  const dash = "—";
  const counts = summary?.connection_counts;
  // The design's buttons: 10px inside, and the primary one has the outline's
  // 1px edge too, so both are 70px wide.
  const chat = (
    <Button
      asChild={true}
      size="sm"
      disabled={!dmOn(agent)}
      className="border border-transparent px-2.5"
    >
      <RouterLink to="/dm/$agentId" params={{ agentId: agent.id }}>
        {t("roster.openChat")}
      </RouterLink>
    </Button>
  );
  return (
    <div className="flex flex-col gap-3" data-slot="roster-panel">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2">
          <AgentTile name={agent.name} />
          <Heading level={2} className="min-w-0 truncate" title={agent.name}>
            {agent.name}
          </Heading>
          {member && manager ? (
            <Badge variant="gray" className="shrink-0">
              {t("roster.manager")}
            </Badge>
          ) : null}
        </div>
        <Text
          as="div"
          variant="meta"
          className="flex items-center gap-1.5 leading-4"
        >
          <State state={state} />
          <span aria-hidden="true">·</span>
          <span>{t("roster.active", { count: activeSessions(agent) })}</span>
        </Text>
      </div>
      {stop ? (
        <Text variant="sub" data-slot="stop-line">
          {emergencyStopLine(t, locale, stop)}
        </Text>
      ) : null}
      {state === "budget" ? <BudgetZeroBanner agent={agent} /> : null}
      {about ? <Text>{about}</Text> : null}
      <div className="flex flex-wrap items-center gap-2">
        {dmOn(agent) ? (
          chat
        ) : (
          <DisabledReason
            reason={t("roster.openChatOff")}
            label={t("roster.openChat")}
          >
            {chat}
          </DisabledReason>
        )}
        {summary ? (
          <Button asChild={true} size="sm" variant="outline" className="px-2.5">
            <RouterLink to="/agents/$id" params={{ id: agent.id }}>
              {t("roster.openDetail")}
            </RouterLink>
          </Button>
        ) : null}
      </div>
      <KeyValueList
        variant="grid"
        className="mt-1 grid-cols-[max-content_minmax(0,1fr)] gap-x-6 border-t pt-3 leading-5 max-md:gap-x-4 max-md:gap-y-1.5"
        items={[
          {
            label: t("roster.model"),
            value: summary?.release_model ? (
              <span className="font-mono">{summary.release_model}</span>
            ) : (
              dash
            ),
          },
          { label: t("roster.team"), value: agent.managing_team_name },
          {
            label: t("roster.release"),
            value: <AgentLastChange agent={agent} />,
          },
          {
            label: t("roster.connections"),
            value: counts
              ? t("roster.connectionsValue", {
                  channels: counts.slack_channels,
                  repositories: counts.github_repositories,
                })
              : dash,
          },
          {
            label: t("roster.routines"),
            value: summary?.routine_count ?? dash,
          },
          {
            label: t("roster.cost"),
            value:
              summary?.cost_usd === undefined
                ? dash
                : format.usd(summary.cost_usd),
          },
        ]}
      />
      <PickedAgentSessions agent={agent} />
    </div>
  );
}

function PickedAgentSessions({ agent }: { readonly agent: AgentListItem }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const sessions = useQuery({
    queryKey: scopedKey(client, "roster-sessions", agent.id),
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions", {
          params: {
            query: { agent_id: agent.id, limit: RECENT_SESSIONS },
          },
        }),
      ) as Promise<ListSessionsResponse>,
    retry: false,
  });
  const total = agent.summary?.session_count;
  let body: ReactNode;
  if (sessions.isPending) {
    body = <Skeleton lines={2} label={t("status.loading.title")} />;
  } else if (sessions.isError) {
    body = (
      <LoadFailure
        error={sessions.error}
        guidance={t("roster.recentFailed")}
        onRetry={() => void sessions.refetch()}
      />
    );
  } else if (sessions.data.items.length === 0) {
    body = <Text variant="sub">{t("roster.recentNone")}</Text>;
  } else {
    body = (
      <ul className="m-0 flex list-none flex-col p-0">
        {sessions.data.items.map((session) => {
          const title =
            session.title ??
            (session.title_deleted_at
              ? t("session.sourceDeleted")
              : shortSessionId(session.id));
          return (
            <li key={session.id} className="border-b last:border-b-0">
              <RouterLink
                to="/sessions/$id"
                params={{ id: session.id }}
                aria-label={t("roster.openSession", { title })}
                className="flex min-w-0 items-center justify-between gap-3 py-2.5 text-foreground no-underline hover:bg-hover"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-medium text-control leading-5">
                    {title}
                  </span>
                  <Text as="span" variant="meta" className="leading-5">
                    <TableTime value={session.created_at} locale={locale} />
                  </Text>
                </span>
                <StatusText
                  status={statusDot("session", session.status)}
                  className="text-control leading-5"
                >
                  {t(sessionStatusLabel(session.status))}
                </StatusText>
              </RouterLink>
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <section
      className="mt-1 flex flex-col gap-1"
      aria-labelledby={`recent-${agent.id}`}
    >
      <Heading
        level={3}
        id={`recent-${agent.id}`}
        className="flex items-baseline gap-1.5 text-control leading-5"
      >
        {t("roster.recent")}
        {total === undefined ? null : (
          <span className="font-normal text-caption text-subtle-foreground tabular-nums">
            {total}
          </span>
        )}
      </Heading>
      {body}
    </section>
  );
}
