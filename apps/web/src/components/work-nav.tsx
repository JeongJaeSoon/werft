import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import type { AgentListItem, AgentSlackAction } from "@werft-ai/contracts";
import {
  agentSlackActionsQuery,
  answerablePendingRequestsQuery,
  repositoryDockerNoticesQuery,
} from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { AgentFace, piledCountText } from "@werft-ai/react/components";
import {
  AppNavGroup,
  AppNavItem,
  AppNavList,
  ItemCount,
  useAppNavRows,
} from "@werft-ai/ui";
import { Bot, ChevronRight, Inbox } from "lucide-react";
import { agentsQuery } from "../api/queries.ts";
import { useCan } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { useOwnerlessAttention } from "./agent-ownerless.tsx";
import {
  listedAgentState,
  RosterStateDot,
  workingSessions,
} from "./agent-state.tsx";
import { useAgentsAllowing } from "./assigned-agents.ts";
import { AssistantNavItem } from "./assistant.tsx";
import { useInboxProposals } from "./inbox-proposals.ts";
import { NewConversation } from "./new-conversation.tsx";
import { type Attention, attentionOf } from "./skill-pending-marker.tsx";
import { useSlackApprovals } from "./slack-approvals.tsx";
import { useSystemNotices } from "./system-notices.tsx";

/** An emergency stop holds the agent, whatever else it is. */
export function emergencyStopped(agent: AgentListItem): boolean {
  return listedAgentState(agent) === "emergencyStopped";
}

/** The screens whose phone header has the new-conversation button. */
export const startsConversations = (pathname: string): boolean =>
  /^\/(inbox|my-sessions|dm)(\/|$)/.test(pathname) ||
  SESSION_PATH.test(pathname) ||
  CARRY_PATH.test(pathname);

/** "My account", its pages, and where Slack and GitHub return to it. */
export const isAccountPath = (pathname: string): boolean =>
  /^\/(account|settings\/linked-accounts)(\/|$)/.test(pathname);

/**
 * A session's own address, with its id, also with the trailing slash the
 * router allows. The lists beside the sessions are not one.
 */
export const SESSION_PATH =
  /^\/sessions\/(?!(?:cleanups|hidden)\/?$)([^/]+)\/?$/;

/** Where a session's conversation is carried on in a new one. */
export const CARRY_PATH = /^\/sessions\/([^/]+)\/carry\/?$/;
const AGENT_PATH = /^\/dm\/([^/]+)/;

// What waits on a person, then what runs, then the rest in the list's order.
const WAITING = 0;
const RUNNING = 1;
const REST = 2;

function agentRank(agent: AgentListItem): number {
  if ((agent.summary?.needs_input_count ?? 0) > 0) return WAITING;
  return workingSessions(agent) > 0 ? RUNNING : REST;
}

/**
 * The agents the menu lists, in its order: those people can talk to, and
 * those an emergency stop holds, which say so. Drafts, paused and archived
 * agents are left out. Equal ranks keep the order they came in.
 */
export function workAgents(agents: readonly AgentListItem[]): AgentListItem[] {
  return agents
    .filter((agent) => agent.activation === "active" || emergencyStopped(agent))
    .sort((a, b) => agentRank(a) - agentRank(b));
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

export function useWorkAgents(): readonly AgentListItem[] {
  const { client } = useWerft();
  const agents = useQuery(agentsQuery(client));
  return agents.data ? workAgents(agents.data.items) : [];
}

/**
 * The Slack setup an agent asks of a person who manages it: the workspace's
 * agent managers see every agent's, an agent's manager only their own.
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
  const manages = useAgentsAllowing("agent.manage");
  const read = useQuery({
    ...agentSlackActionsQuery(client),
    enabled: manages.any,
  });
  const asksNone = !manages.any && manages.read.isSuccess;
  const known = read.isSuccess || asksNone;
  const setups = read.isError
    ? []
    : (read.data?.items ?? []).flatMap((agent) => {
        const action = agent.summary?.slack_action;
        return action && manages.on(agent.id) ? [{ agent, action }] : [];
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

/** Every line the inbox lists: the requests the reader can answer, their work that stopped, the accounts it waits for, the setup asked of them and the notices that leave something to do. */
export function useInboxCount() {
  const { client } = useWerft();
  const canRead = useCan("sessions:read");
  const requests = useQuery({
    ...answerablePendingRequestsQuery(client),
    select: ({
      items,
      stopped_waits = [],
      session_endings = [],
      account_notices = [],
      more,
    }) => ({
      count:
        items.length +
        stopped_waits.length +
        session_endings.length +
        account_notices.length,
      more,
    }),
    enabled: canRead,
  }).data;
  const setup = useSetupRead();
  const docker = useDockerNoticeRead();
  const proposals = useInboxProposals();
  const approvals = useSlackApprovals();
  const notices = useSystemNotices();
  const known =
    setup.known &&
    docker.known &&
    proposals.known &&
    approvals.known &&
    notices.known;
  // The list shows no line until the requests are read, so neither does the badge.
  if (requests === undefined) return undefined;
  const count =
    requests.count +
    proposals.items.length +
    setup.setups.length +
    docker.notices.length +
    notices.todos.length +
    // One line, however many apps it stands for.
    (approvals.left > 0 ? 1 : 0);
  // Nothing waits, or the rest is still unread: neither is a number to show.
  if (count === 0) return undefined;
  return { count, more: requests.more || proposals.more || !known };
}

/** What waits in the pages of the agents, for whoever may settle it. */
export function useAgentsAttention(): Attention {
  const { t } = useI18n();
  const count = useSlackApprovals().left;
  return attentionOf([
    useOwnerlessAttention(),
    { count, label: t("slackApprovals.todo", { count }) },
  ]);
}

/** The list of the agents and the pages beside it. */
const AGENTS_PAGE = /^\/agents(?:\/(?:new|ownerless|slack-approvals))?\/?$/;

/** The heading's link to every agent, with what waits there before it. */
function AllAgentsLink({
  waiting,
  onNavigate,
}: {
  readonly waiting: Attention;
  readonly onNavigate: () => void;
}) {
  const { t } = useI18n();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const shown = t("shell.all");
  const name = t("shell.agentsAll");
  const waits = waiting.count > 0 ? [waiting.label] : [];
  return (
    <Link
      to="/agents"
      activeOptions={{ exact: true }}
      aria-current={AGENTS_PAGE.test(pathname) ? "page" : undefined}
      // Starts with the word shown, so a voice command saying it reaches it.
      aria-label={[shown, name, ...waits].join(", ")}
      title={[name, ...waits].join(" · ")}
      onClick={onNavigate}
      className="-my-1 -mr-1 inline-flex h-6 items-center rounded-[var(--werft-radius-key)] px-1 font-normal text-subtle-foreground no-underline hover:bg-sidebar-hover hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-sidebar-selected-text"
    >
      {waits.length > 0 ? (
        <span aria-hidden="true" className="mr-1 flex">
          <ItemCount
            count={waiting.count}
            countLabel={undefined}
            tone="attention"
          />
        </span>
      ) : null}
      {shown}
      <ChevronRight aria-hidden="true" className="size-3 stroke-[1.5]" />
    </Link>
  );
}

/** The most agents listed; a short window draws fewer. */
const AGENT_ROWS = 20;

/**
 * The menu's list: the new conversation, the inbox, the person's assistant
 * and the agents. Folded, the agents are one row with their total.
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
  const inbox = useInboxCount();
  const waiting = useAgentsAttention();
  const { ref, shown } = useAppNavRows([agents.length], AGENT_ROWS);
  const agentRows = rowsShown(
    agents,
    shown,
    agents.find((agent) => agent.id === agentId),
  );
  const agentsTotal = piledCountText(agents.length);
  return (
    <AppNavList aria-label={label} ref={ref}>
      <NewConversation agents={agents} onStarted={onNavigate} />
      <AppNavItem
        icon={<Inbox aria-hidden="true" />}
        {...(inbox
          ? {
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
          {t("menu.inbox")}
        </Link>
      </AppNavItem>
      <AssistantNavItem onNavigate={onNavigate} />
      <AppNavGroup
        label={t("shell.group.agents")}
        only="open"
        action={<AllAgentsLink waiting={waiting} onNavigate={onNavigate} />}
      >
        <AppNavItem
          only="collapsed"
          icon={<Bot aria-hidden="true" />}
          {...(waiting.count > 0
            ? {
                count: waiting.count,
                countFolded: countFolded(waiting.count),
                countLabel: waiting.label,
                countTone: "attention" as const,
              }
            : {
                count: agentsTotal,
                countFolded: countFolded(agents.length),
              })}
          asChild={true}
        >
          <Link
            to="/agents"
            activeOptions={{ exact: true }}
            onClick={onNavigate}
          >
            {t("shell.agentsAll")}
          </Link>
        </AppNavItem>
        {agentRows.map((agent) => (
          <AppNavItem
            key={agent.id}
            only="open"
            icon={<AgentFace agent={agent} />}
            end={<RosterStateDot agent={agent} />}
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
    </AppNavList>
  );
}
