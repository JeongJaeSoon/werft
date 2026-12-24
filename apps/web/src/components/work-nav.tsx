import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import type {
  AgentListItem,
  AgentSlackAction,
  SessionSummary,
} from "@werft-ai/contracts";
import {
  administeredAgentsQuery,
  agentSlackActionsQuery,
  answerablePendingRequestsQuery,
  repositoryDockerNoticesQuery,
  SIDEBAR_SESSION_ROWS,
  sessionQuery,
  startedSessionCountsQuery,
  startedSessionsQuery,
} from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  piledCountText,
  shortSessionId,
  statusDot,
} from "@werft-ai/react/components";
import {
  AppNavGroup,
  AppNavItem,
  AppNavList,
  StatusDot,
  type StatusDotStatus,
  useAppNavRows,
} from "@werft-ai/ui";
import { Bot, ChevronRight, Inbox, List } from "lucide-react";
import type { ReactNode } from "react";
import { agentsQuery } from "../api/queries.ts";
import { useCan, useHasPermission, useMe } from "../auth/guard.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { AgentTile } from "./agent-avatar.tsx";
import { EmergencyStopWord, listedAgentState } from "./agent-state.tsx";
import { useInboxProposals } from "./inbox-proposals.ts";
import { NewConversation } from "./new-conversation.tsx";

/** An emergency stop holds the agent, whatever else it is. */
export function emergencyStopped(agent: AgentListItem): boolean {
  return listedAgentState(agent) === "emergencyStopped";
}

/**
 * The addresses the work side stands for: the inbox, the conversations with
 * agents, the person's own sessions and a session opened from them, and the
 * teams and account pages the account menu leads to. The sessions list itself
 * is the admin side's.
 */
export function isWorkPath(pathname: string): boolean {
  return (
    /^\/(inbox|my-sessions|dm|teams)(\/|$)/.test(pathname) ||
    isAccountPath(pathname) ||
    SESSION_PATH.test(pathname)
  );
}

/** "My account", its pages, and where Slack and GitHub return to it. */
export const isAccountPath = (pathname: string): boolean =>
  /^\/(account|settings\/linked-accounts)(\/|$)/.test(pathname);

/**
 * A session's own address, with its id, also with the trailing slash the
 * router allows. The cleanups list beside the sessions is not one.
 */
export const SESSION_PATH = /^\/sessions\/(?!cleanups\/?$)([^/]+)\/?$/;
const AGENT_PATH = /^\/dm\/([^/]+)/;

// What waits on a person, then what runs, then the rest in the list's order.
const WAITING = 0;
const RUNNING = 1;
const REST = 2;

function agentRank(agent: AgentListItem): number {
  if ((agent.summary?.needs_input_count ?? 0) > 0) return WAITING;
  return (agent.summary?.running_count ?? 0) > 0 ? RUNNING : REST;
}

function sessionRank(session: Pick<SessionSummary, "status">): number {
  if (session.status === "needs_input") return WAITING;
  return session.status === "running" || session.status === "queued"
    ? RUNNING
    : REST;
}

/** Stable: equal ranks keep the order they came in. */
function byRank<T>(items: readonly T[], rank: (item: T) => number): T[] {
  return items
    .map((item, at) => ({ item, at, rank: rank(item) }))
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map(({ item }) => item);
}

/**
 * The agents the work side lists, in its order: those people can talk to,
 * and those an emergency stop holds, which say so. Drafts, paused and
 * archived agents are left out.
 */
export function workAgents(agents: readonly AgentListItem[]): AgentListItem[] {
  return byRank(
    agents.filter(
      (agent) => agent.activation === "active" || emergencyStopped(agent),
    ),
    agentRank,
  );
}

/**
 * The person's sessions from the lists read by status and the newest, each
 * once, in the work side's order.
 */
export function workSessions(
  lists: readonly (readonly SessionSummary[])[],
): SessionSummary[] {
  const seen = new Set<string>();
  const merged: SessionSummary[] = [];
  for (const list of lists) {
    for (const session of list) {
      if (seen.has(session.id)) continue;
      seen.add(session.id);
      merged.push(session);
    }
  }
  return byRank(merged, sessionRank);
}

/**
 * The first `shown` of `ordered`; the open page's own row is always among
 * them, in the last place when it is further down or not in `ordered` at all.
 */
export function rowsShown<T extends { readonly id: string }>(
  ordered: readonly T[],
  shown: number,
  current: T | undefined,
): T[] {
  const top = ordered.slice(0, shown);
  if (current === undefined || top.some((row) => row.id === current.id))
    return top;
  return [...top.slice(0, Math.max(shown - 1, 0)), current];
}

/** Past 1,000 a count reads "1,000+"; folded, "1k+". */
export function countFolded(total: number): string | undefined {
  if (total > 1_000) return "1k+";
  return total === 1_000 ? "1k" : undefined;
}

export const AGENT_DOT_LABEL = {
  wait: "sessions.status.needs_input",
  run: "sessions.status.running",
  idle: "sessions.status.idle",
} as const satisfies Partial<Record<StatusDotStatus, MessageKey>>;

function agentDot(agent: AgentListItem): keyof typeof AGENT_DOT_LABEL {
  const rank = agentRank(agent);
  return rank === WAITING ? "wait" : rank === RUNNING ? "run" : "idle";
}

/** The dot is colour only, so its name goes beside it for screen readers. */
export function Dot({
  status,
  children,
}: {
  readonly status: StatusDotStatus;
  readonly children: ReactNode;
}) {
  return (
    <>
      <StatusDot status={status} />
      <span className="sr-only">, {children}</span>
    </>
  );
}

function useWorkAgents(): readonly AgentListItem[] {
  const { client } = useWerft();
  const agents = useQuery(agentsQuery(client));
  return agents.data ? workAgents(agents.data.items) : [];
}

function useWorkSessions(currentId: string | undefined) {
  const { client } = useWerft();
  const canRead = useCan("sessions:read");
  const me = useMe()?.user?.id;
  const waiting = useQuery({
    ...startedSessionsQuery(client, "needs_input"),
    enabled: canRead,
  });
  const running = useQuery({
    ...startedSessionsQuery(client, "running"),
    enabled: canRead,
  });
  const newest = useQuery({
    ...startedSessionsQuery(client, null),
    enabled: canRead,
  });
  const counts = useQuery({
    ...startedSessionCountsQuery(client),
    enabled: canRead,
  });
  // The open session as its screen read it: one the person started shows
  // here even when it is past the lists read.
  const open = useQuery({
    ...sessionQuery(client, currentId ?? ""),
    enabled: false,
  }).data;
  const ordered = workSessions(
    [waiting.data, running.data, newest.data].map((page) => page?.items ?? []),
  );
  return {
    ordered,
    current:
      open !== undefined &&
      currentId !== undefined &&
      open.created_by?.user_id === me
        ? (ordered.find((session) => session.id === currentId) ?? open)
        : ordered.find((session) => session.id === currentId),
    total: counts.data?.total ?? ordered.length,
  };
}

/**
 * The Slack setup an agent asks of a person who manages it: the workspace's
 * agent managers see every agent's, an agent's admin only their own.
 */
export function useInboxSetups(): readonly {
  readonly agent: AgentListItem;
  readonly action: AgentSlackAction;
}[] {
  return useSetupRead().setups;
}

/** The setups, and whether their reads answered: none yet is not none. */
function useSetupRead() {
  const { client } = useWerft();
  const managesAgents = useHasPermission("agent.manage");
  const administered = useQuery({
    ...administeredAgentsQuery(client),
    enabled: !managesAgents,
  });
  const read = useQuery({
    ...agentSlackActionsQuery(client),
    enabled: managesAgents || (administered.data?.items.length ?? 0) > 0,
  });
  const asksNone =
    !managesAgents &&
    administered.isSuccess &&
    administered.data.items.length === 0;
  const known = read.isSuccess || asksNone;
  const mine = new Set(administered.data?.items.map((agent) => agent.id));
  const setups = read.isError
    ? []
    : (read.data?.items ?? []).flatMap((agent) => {
        const action = agent.summary?.slack_action;
        return action && (managesAgents || mine.has(agent.id))
          ? [{ agent, action }]
          : [];
      });
  return { setups, known };
}

/** The repositories that turned docker on; the server answers for the reader alone. */
export function useInboxDockerNotices() {
  return useDockerNoticeRead().notices;
}

function useDockerNoticeRead() {
  const { client } = useWerft();
  const read = useQuery(repositoryDockerNoticesQuery(client));
  return {
    notices: read.isError ? [] : (read.data?.items ?? []),
    known: read.isSuccess,
  };
}

/** Every line the inbox lists: the requests the reader can answer, their work that stopped and the setup asked of them. */
export function useInboxCount() {
  const { client } = useWerft();
  const canRead = useCan("sessions:read");
  const requests = useQuery({
    ...answerablePendingRequestsQuery(client),
    select: ({ items, stopped_waits = [], more }) => ({
      count: items.length + stopped_waits.length,
      more,
    }),
    enabled: canRead,
  }).data;
  const setup = useSetupRead();
  const docker = useDockerNoticeRead();
  const proposals = useInboxProposals();
  const known = setup.known && docker.known && proposals.known;
  // The list shows no line until the requests are read, so neither does the badge.
  if (requests === undefined) return undefined;
  const count =
    requests.count +
    proposals.items.length +
    setup.setups.length +
    docker.notices.length;
  // Nor does it say 0 while the rest is unread; a count stops short then.
  if (!known && count === 0) return undefined;
  return { count, more: requests.more || proposals.more || !known };
}

/** The heading's link to a whole list: "전체 30 ›", named for what it opens. */
function AllLink({
  to,
  name,
  total,
  onNavigate,
}: {
  readonly to: "/dm" | "/my-sessions";
  readonly name: string;
  readonly total: number | string;
  readonly onNavigate: () => void;
}) {
  const { t } = useI18n();
  const shown = t("shell.all", { count: total });
  return (
    <Link
      to={to}
      activeOptions={{ exact: true }}
      // Starts with the words shown, so a voice command saying them reaches it.
      aria-label={`${shown}, ${name}`}
      title={name}
      onClick={onNavigate}
      className="-my-1 -mr-1 inline-flex h-6 items-center gap-0.5 rounded-[var(--werft-radius-key)] px-1 font-normal text-subtle-foreground tabular-nums no-underline hover:bg-sidebar-hover hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-sidebar-selected-text"
    >
      {shown}
      <ChevronRight aria-hidden="true" className="size-3 stroke-[1.5]" />
    </Link>
  );
}

/**
 * The work side's list: the new conversation, the inbox, and the person's
 * agents and sessions, the first few of each and a way to all of them.
 * Folded, each list is one row with its total.
 */
export function WorkNavList({
  label,
  onNavigate,
}: {
  readonly label: string;
  readonly onNavigate: () => void;
}) {
  const { t } = useI18n();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const agentId = AGENT_PATH.exec(pathname)?.[1];
  const agents = useWorkAgents();
  const sessions = useWorkSessions(SESSION_PATH.exec(pathname)?.[1]);
  const inbox = useInboxCount();
  const { ref, shown } = useAppNavRows(
    [agents.length, sessions.total],
    SIDEBAR_SESSION_ROWS,
  );
  const agentRows = rowsShown(
    agents,
    shown,
    agents.find((agent) => agent.id === agentId),
  );
  const sessionRows = rowsShown(sessions.ordered, shown, sessions.current);
  const agentsTotal = piledCountText(agents.length);
  const sessionsTotal = piledCountText(sessions.total);
  return (
    <AppNavList aria-label={label} ref={ref}>
      <NewConversation agents={agents} onStarted={onNavigate} />
      <AppNavItem
        icon={<Inbox aria-hidden="true" />}
        {...(inbox
          ? {
              // Text, so 0 keeps its badge too.
              count: inbox.more ? `${inbox.count}+` : `${inbox.count}`,
              countLabel: t(
                inbox.more ? "shell.inboxWaitingMore" : "shell.inboxWaiting",
                {
                  count: inbox.count,
                },
              ),
              countTone: "attention" as const,
            }
          : {})}
        asChild={true}
      >
        <Link to="/inbox" onClick={onNavigate}>
          {t("nav.inbox")}
        </Link>
      </AppNavItem>
      <AppNavGroup
        label={t("shell.group.agents")}
        only="open"
        action={
          <AllLink
            to="/dm"
            name={t("shell.agentsAll")}
            total={agentsTotal}
            onNavigate={onNavigate}
          />
        }
      >
        <AppNavItem
          only="collapsed"
          icon={<Bot aria-hidden="true" />}
          count={agentsTotal}
          countFolded={countFolded(agents.length)}
          asChild={true}
        >
          <Link to="/dm" activeOptions={{ exact: true }} onClick={onNavigate}>
            {t("shell.agentsAll")}
          </Link>
        </AppNavItem>
        {agentRows.map((agent) => (
          <AppNavItem
            key={agent.id}
            only="open"
            icon={<AgentTile name={agent.name} />}
            end={
              emergencyStopped(agent) ? (
                <Dot status="failed">
                  <EmergencyStopWord short={false} />
                </Dot>
              ) : (
                <Dot status={agentDot(agent)}>
                  {t(AGENT_DOT_LABEL[agentDot(agent)])}
                </Dot>
              )
            }
            title={agent.name}
            asChild={true}
          >
            <Link
              to="/dm/$agentId"
              params={{ agentId: agent.id }}
              activeOptions={{ includeSearch: false }}
              onClick={onNavigate}
            >
              {agent.name}
            </Link>
          </AppNavItem>
        ))}
      </AppNavGroup>
      <AppNavGroup
        label={t("shell.group.sessions")}
        only="open"
        action={
          <AllLink
            to="/my-sessions"
            name={t("shell.sessionsAll")}
            total={sessionsTotal}
            onNavigate={onNavigate}
          />
        }
      >
        <AppNavItem
          only="collapsed"
          icon={<List aria-hidden="true" />}
          count={sessionsTotal}
          countFolded={countFolded(sessions.total)}
          asChild={true}
        >
          <Link to="/my-sessions" onClick={onNavigate}>
            {t("shell.sessionsAll")}
          </Link>
        </AppNavItem>
        {sessionRows.map((session) => (
          <SessionNavRow
            key={session.id}
            session={session}
            onNavigate={onNavigate}
          />
        ))}
      </AppNavGroup>
    </AppNavList>
  );
}

const SESSION_STATUS_LABEL = {
  queued: "sessions.status.queued",
  running: "sessions.status.running",
  needs_input: "sessions.status.needs_input",
  idle: "sessions.status.idle",
  failed: "sessions.status.failed",
  stopped: "sessions.status.stopped",
} as const satisfies Record<SessionSummary["status"], MessageKey>;

// The status comes from the server, and this layout is on every work screen:
// one the build has not learned must not take them all down.
export function sessionStatusLabel(status: string): MessageKey {
  return Object.hasOwn(SESSION_STATUS_LABEL, status)
    ? SESSION_STATUS_LABEL[status as SessionSummary["status"]]
    : "shell.statusUnknown";
}

function SessionNavRow({
  session,
  onNavigate,
}: {
  readonly session: Pick<
    SessionSummary,
    "id" | "title" | "title_deleted_at" | "agent" | "status"
  >;
  readonly onNavigate: () => void;
}) {
  const { t } = useI18n();
  const title =
    session.title ??
    (session.title_deleted_at
      ? t("session.sourceDeleted")
      : shortSessionId(session.id));
  const agent = session.agent?.name;
  return (
    <AppNavItem
      only="open"
      icon={<AgentTile name={agent ?? ""} />}
      end={
        <Dot status={statusDot("session", session.status)}>
          {t(sessionStatusLabel(session.status))}
        </Dot>
      }
      title={agent ? `${agent} · ${title}` : title}
      asChild={true}
    >
      <Link
        to="/sessions/$id"
        params={{ id: session.id }}
        activeOptions={{ includeSearch: false }}
        onClick={onNavigate}
      >
        {title}
      </Link>
    </AppNavItem>
  );
}
