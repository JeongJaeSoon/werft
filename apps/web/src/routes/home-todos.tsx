import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ApiError, unwrap } from "@werft-ai/client";
import type {
  AgentBudgetLimitResponse,
  AgentListItem,
  AgentSlackAction,
  ApiKeyView,
  UsageBreakdownResponse,
} from "@werft-ai/contracts";
import {
  apiKeysQuery,
  linkedAccountsQuery,
  pendingRequestsQuery,
  queryKeysOf,
  waitingSessionsQuery,
} from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { OPERATIONS_MESSAGES } from "@werft-ai/react/components";
import {
  formatElapsed,
  formatRelativeTime,
  ItemCount,
  MoreLink,
  Section,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { Fragment, type ReactElement, type ReactNode } from "react";
import {
  administeredAgentsQuery,
  agentSlackActionsQuery,
  agentSummariesQuery,
  scopedKey,
} from "../api/queries.ts";
import { useHasPermission, useRole } from "../auth/guard.tsx";
import { useInstallationStatusRead } from "../components/installation-notices.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  SLACK_APPROVALS_PATH,
  slackApprovalsTodo,
  useSlackApprovals,
} from "../components/slack-approvals.tsx";
import { useSlackOverduePurges } from "../components/slack-overdue-purges.tsx";
import { useInboxCount } from "../components/work-nav.tsx";
import { knownCodeLabel, useI18n } from "../i18n/i18n.tsx";
import { objectParticle, subjectParticle } from "../i18n/korean-particle.ts";
import { expiryState } from "./api-keys.tsx";
import {
  openEgressRequestsQuery,
  useOpenEgressRequestCount,
} from "./egress-allow-requests-data.ts";
import { useInstallationLimits } from "./execution-now.tsx";
import { settingsConnectionsQuery } from "./settings-entries.tsx";
import { skillsQuery, usePendingSkillCount } from "./skills-data.ts";
import { usagePeriod } from "./usage.tsx";

// GET /v1/agents' cap on `ids` (contracts AGENT_IDS_MAX); this app imports
// no contracts values.
const NAMED_AGENTS_MAX = 100;
const STALE_WAIT_MS = 30 * 60 * 1000;
const LINK_SERVICE = {
  slack: { name: "Slack", use: "linked.use.slack" },
  github: { name: "GitHub", use: "linked.use.github" },
} as const;

export interface Todo {
  readonly id: string;
  readonly title: string;
  readonly note: ReactNode;
  readonly link: ReactElement;
}

/** The overview's 30 days, by agent: the cost card and the budget to-dos. */
export function useAgentCosts() {
  const { client } = useWerft();
  const scope = useHasPermission("usage.installation_read")
    ? "installation"
    : "me";
  const { since, until } = usagePeriod(30);
  return useQuery({
    queryKey: scopedKey(client, "home-usage-agents", scope, since, until),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/breakdown", {
          params: { query: { scope, since, until, by: "agent" } },
        }),
      ) as Promise<UsageBreakdownResponse>,
    retry: false,
  });
}

/**
 * The longest wait and how many sessions have waited long. Both stay unknown
 * unless one page holds every waiting session and every list answered: a
 * partial read would name the wrong request.
 */
export function useWaits(now: number, live = true) {
  const { client } = useWerft();
  const waiting = useQuery(waitingSessionsQuery(client));
  // A failed refetch keeps the old page in data, so it must have succeeded.
  const complete = waiting.isSuccess && waiting.data.next_cursor === null;
  return useQueries({
    queries: (waiting.data?.items ?? []).map((session) => ({
      ...pendingRequestsQuery(client, session.id),
      ...(live ? {} : { refetchInterval: false as const }),
    })),
    combine: (lists) => {
      const settled =
        !waiting.isLoading && lists.every((list) => !list.isLoading);
      const reads = [waiting, ...lists];
      // The page stopped short of every waiting session.
      const partial = !!waiting.data?.next_cursor;
      if (!complete || !lists.every((list) => list.isSuccess))
        return { settled, reads, partial, known: false as const };
      const staleBefore = new Date(now - STALE_WAIT_MS).toISOString();
      const firsts = lists.flatMap((list) => {
        const first = (list.data?.items ?? [])
          .map((request) => request.created_at)
          .sort()[0];
        return first ? [first] : [];
      });
      return {
        settled,
        reads,
        partial,
        known: true as const,
        oldest: firsts.sort()[0],
        stale: firsts.filter((at) => at < staleBefore).length,
      };
    },
  });
}

/** What of a read says whether a to-do can be trusted to be absent. */
interface Read {
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly error: unknown;
  readonly refetch: () => unknown;
}

/**
 * A read that failed. One refused or not there is not: what it would list is
 * not the reader's to see.
 */
export function failedRead(read: Read): boolean {
  if (!read.isError) return false;
  const code = read.error instanceof ApiError ? read.error.code : undefined;
  return code !== "FORBIDDEN" && code !== "NOT_FOUND";
}

type SlackAsk = {
  readonly agent: AgentListItem;
  readonly action: AgentSlackAction;
};

/** One row per kind of thing the agents' Slack tabs ask. */
function slackAsks(agents: readonly AgentListItem[]): SlackAsk[][] {
  const kinds = new Map<string, SlackAsk[]>();
  for (const agent of agents) {
    const action = agent.summary?.slack_action;
    const asks: AgentSlackAction[] = action ? [action] : [];
    if (
      (agent.summary?.pending_channel_count ?? 0) > 0 &&
      action !== "channel_pending"
    )
      asks.push("channel_pending");
    for (const ask of asks) {
      // Its note names the agent's own app to invite, so it is not grouped.
      const kind =
        ask === "managing_channel_invite_needed" ? `${ask}:${agent.id}` : ask;
      kinds.set(kind, [...(kinds.get(kind) ?? []), { agent, action: ask }]);
    }
  }
  return [...kinds.values()];
}

/**
 * What waits on whoever looks after the workspace, one row per kind. `live`
 * false reads each waiting session once, for a count that needs no beat.
 */
export function useHomeTodos(now: number, live = true) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const format = OPERATIONS_MESSAGES[locale].format;
  const role = useRole();
  const operator = useHasPermission("usage.installation_read");
  const managesAgents = useHasPermission("agent.manage");
  const administered = useQuery({
    ...administeredAgentsQuery(client),
    enabled: role !== undefined && role !== "admin",
  });
  const slackActions = useQuery({
    ...agentSlackActionsQuery(client),
    enabled: managesAgents || (administered.data?.items.length ?? 0) > 0,
  });
  const slackApprovals = useSlackApprovals();
  const pendingSkills = usePendingSkillCount();
  const egress = useOpenEgressRequestCount();
  // The same reads as the two counts, for whether they answered.
  const manages = useHasPermission("workspace.manage");
  const skills = useQuery(skillsQuery(client, manages));
  const egressRead = useQuery(openEgressRequestsQuery(client, manages));
  const limits = useInstallationLimits(operator);
  const overdue = useSlackOverduePurges();
  const installation = useInstallationStatusRead();
  const connections = useQuery(
    settingsConnectionsQuery(
      client,
      useHasPermission("installation.settings.manage"),
    ),
  );
  const waits = useWaits(now, live);
  const linked = useQuery(linkedAccountsQuery(client));
  const keys = useQuery(apiKeysQuery(client));
  // A key an admin gave an expiry shows from then, not only in its last week.
  const expiring = (keys.data?.items ?? []).filter((key) => {
    const state = expiryState(key.expires_at);
    return (
      key.revoked_at === null &&
      (state === "soon" || (state === "later" && !!key.lifetime_applied_at))
    );
  });
  const costs = useAgentCosts();
  // Only this read tells of a call too large for what was left of a budget:
  // the use alone still shows room. The server lists the reader's own.
  const alerts = useQuery({
    queryKey: scopedKey(client, "agent-budget-alerts"),
    queryFn: async () =>
      (await unwrap(client.GET("/v1/agent-budget-alerts"))).items,
    retry: false,
  });
  // A budget is read by workspace admins and the agent's admins alone.
  const costAgents = costs.isError
    ? []
    : (costs.data?.rows.flatMap((row) =>
        row.key !== null &&
        (role === "admin" ||
          administered.data?.items.some((agent) => agent.id === row.key))
          ? [{ id: row.key, name: row.label ?? row.key }]
          : [],
      ) ?? []);
  // The cost list may hold the reader's own use alone, and an agent reaches its
  // lines on anyone's; whether it stands past one still is its budget's to say.
  const budgetAgents = [
    ...costAgents,
    ...(alerts.data ?? [])
      .filter(({ agent_id }) => costAgents.every(({ id }) => id !== agent_id))
      .map((alert) => ({ id: alert.agent_id, name: alert.agent_name })),
  ];
  const budgets = useQueries({
    queries: budgetAgents.map((agent) => ({
      queryKey: [...queryKeysOf(client).agent(agent.id), "budget-limit"],
      queryFn: () =>
        unwrap(
          client.GET("/v1/agents/{id}/budget-limit", {
            params: { path: { id: agent.id } },
          }),
        ) as Promise<AgentBudgetLimitResponse>,
      retry: false,
    })),
  });
  const named = [
    ...new Set(expiring.flatMap((key) => (key.agent_id ? [key.agent_id] : []))),
  ].slice(0, NAMED_AGENTS_MAX);
  const agents = useQuery({
    ...agentSummariesQuery(client, named),
    enabled: managesAgents && named.length > 0,
  });

  const todos: Todo[] = [];

  // A legal deadline already passed leads the list.
  for (const line of overdue.lines)
    todos.push({
      id: `slack-overdue:${line.id}`,
      title: line.title,
      note: line.note,
      link: (
        <Link to="/settings/workspace/integrations/slack">
          {t("workspace.slackOverdue.open")}
        </Link>
      ),
    });

  const keyTrouble =
    manages && !installation.isError
      ? installation.data?.key_service_trouble
      : undefined;
  if (keyTrouble)
    todos.push({
      id: "key-service",
      title: t("home.todo.keyService"),
      note: t("home.todo.keyServiceSince", {
        since: formatRelativeTime(keyTrouble.since, locale, now, {
          inSentence: true,
        }),
      }),
      link: (
        <Link to="/settings/workspace/model-connections">
          {t("home.todo.toConnections")}
        </Link>
      ),
    });

  for (const { id, state, refusals = [] } of connections.isError
    ? []
    : (connections.data?.items ?? [])) {
    // A refused key refuses every model.
    const key = refusals.find((refusal) => refusal.model === null);
    const said = key === undefined ? refusals : [key];
    const since = said.map((refusal) => refusal.since).sort()[0];
    if (since === undefined || state === "disabled") continue;
    todos.push({
      id: `connection:${id}`,
      title:
        key === undefined
          ? t("home.todo.modelsRefused", {
              id,
              models: said.map((refusal) => refusal.model).join(", "),
            })
          : t("home.todo.keyRefused", { id }),
      note: t("settings.connections.refused.since", {
        since: formatRelativeTime(since, locale, now, { inSentence: true }),
      }),
      link: (
        <Link to="/settings/workspace/model-connections">
          {t("home.todo.toConnections")}
        </Link>
      ),
    });
  }

  if (waits.known && waits.stale > 0 && waits.oldest)
    todos.push({
      id: "stale-wait",
      title: t("home.todo.staleWait", { count: waits.stale }),
      note: t("home.todo.staleWaitNote", {
        age: formatElapsed(waits.oldest, locale, now),
      }),
      link: (
        <Link to="/sessions" search={{ status: "needs_input" }}>
          {t("home.todo.toSessions")}
        </Link>
      ),
    });

  // A failed refetch keeps the old page, which may name fixed agents.
  const slack =
    slackActions.data && !slackActions.isError ? slackActions.data.items : [];
  for (const asks of slackAsks(slack)) {
    const [first] = asks;
    if (!first) continue;
    const { agent, action } = first;
    const names = asks.map((ask) => ask.agent.name).join(", ");
    const reason = knownCodeLabel(t, "agents.slackAction", action);
    const cta = knownCodeLabel(t, "home.todo.cta", action);
    const label = t("home.todo.ctaName", { action: cta, agent: agent.name });
    todos.push({
      id: `slack:${action}:${agent.id}`,
      title:
        asks.length === 1
          ? t("home.todo.slack", { reason })
          : t("home.todo.slackMany", { reason, count: asks.length }),
      note: t("home.todo.note", {
        agent: names,
        effect: knownCodeLabel(t, "home.todo.effect", action, {
          // Korean marks the name as the object with a particle it decides.
          agent:
            locale === "ko"
              ? `${agent.name}${objectParticle(agent.name)}`
              : agent.name,
        }),
      }),
      link:
        asks.length > 1 ? (
          <Link to="/agents">{t("home.todo.toAgents")}</Link>
        ) : action === "managing_channel_unset" ? (
          // The managing channel is the team's, so its fix is on the team's page.
          <Link
            to="/members/teams/$teamId"
            params={{ teamId: agent.managing_team_id }}
            aria-label={label}
          >
            {cta}
          </Link>
        ) : (
          <Link
            to="/agents/$id"
            params={{ id: agent.id }}
            search={{ tab: "slack" }}
            aria-label={label}
          >
            {cta}
          </Link>
        ),
    });
  }

  if (slackApprovals.approvals && slackApprovals.left > 0)
    todos.push({
      id: "slack-approvals",
      ...slackApprovalsTodo(t, slackApprovals.approvals),
      link: <Link to={SLACK_APPROVALS_PATH}>{t("slackApprovals.go")}</Link>,
    });

  const parked = slack.filter(
    (agent) => (agent.summary?.parked_wait_count ?? 0) > 0,
  );
  if (parked.length > 0)
    todos.push({
      id: "parked",
      title: t("home.todo.parked", {
        count: parked.reduce(
          (sum, agent) => sum + (agent.summary?.parked_wait_count ?? 0),
          0,
        ),
      }),
      note: t("home.todo.note", {
        agent: parked.map((agent) => agent.name).join(", "),
        effect: t("home.todo.effect.parked"),
      }),
      link: (
        <Link to="/sessions" search={{ status: "needs_input" }}>
          {t("home.todo.cta.parked")}
        </Link>
      ),
    });

  budgetAgents.forEach((agent, index) => {
    const data = budgets[index]?.data;
    if (!data) return;
    const limit = data.limit.cost_usd;
    const used = data.usage.cost_usd;
    const alert = alerts.data?.find((alert) => alert.agent_id === agent.id);
    const stopped = used.stopped || alert?.percent === 100;
    // Refused for a call's size: the use, read since, may have reached the line.
    const short =
      alert?.short === true &&
      !(alert.percent === 100 ? used.stopped : used.agent_stopped);
    // An agent with a budget of 0 waits for one; it has not used one up.
    if (limit === 0 || !(stopped || short || used.agent_stopped)) return;
    const spent = used.spent + used.reserved;
    const since = Date.parse(data.usage.period_start);
    // The month's pace so far, carried to what is left of the limit.
    const out = new Date(now + ((limit - spent) / spent) * (now - since));
    todos.push({
      id: `budget:${agent.id}`,
      title: t(
        short
          ? stopped
            ? "home.todo.budgetShort"
            : "home.todo.budgetStoppedShort"
          : stopped
            ? "home.todo.budgetOut"
            : "home.todo.budgetStopped",
        {
          agent:
            locale === "ko"
              ? `${agent.name}${subjectParticle(agent.name)}`
              : agent.name,
          percent: Math.floor((spent / limit) * 100),
        },
      ),
      note: short
        ? t("home.todo.budgetShortNote")
        : stopped || spent <= 0
          ? t("home.todo.budgetOutNote")
          : t("home.todo.budgetPace", {
              date: new Intl.DateTimeFormat(locale, {
                month: "long",
                day: "numeric",
              }).format(out),
            }),
      link: (
        <Link
          to="/agents/$id"
          params={{ id: agent.id }}
          search={{ tab: "settings" }}
        >
          {t("home.todo.toBudget")}
        </Link>
      ),
    });
  });

  if (pendingSkills > 0)
    todos.push({
      id: "skills",
      title: t("skills.home.title", { count: pendingSkills }),
      note: t("skills.home.note"),
      link: (
        <Link
          to="/settings/workspace/skills"
          aria-label={t("skills.home.ctaName")}
        >
          {t("skills.home.cta")}
        </Link>
      ),
    });

  if (egress > 0)
    todos.push({
      id: "egress",
      title: t("networkAccess.requests.marker", { count: egress }),
      note: t("home.todo.egressNote"),
      link: (
        <Link
          to="/settings/workspace/network-access"
          search={{ tab: "requests" }}
        >
          {t("home.todo.toNetwork")}
        </Link>
      ),
    });

  if (expiring.length > 0) {
    const keyName = (key: ApiKeyView) =>
      key.name ??
      (key.kind === "agent"
        ? (agents.data?.items.find((agent) => agent.id === key.agent_id)
            ?.name ?? t("apiKeys.kind.agent"))
        : t("apiKeys.kind.personal"));
    todos.push({
      id: "keys",
      title: t("home.todo.keys", { count: expiring.length }),
      note: expiring.map((key, index) => (
        <Fragment key={key.id}>
          {index > 0 ? " · " : null}
          <TextLink asChild>
            <Link
              to="/account"
              hash={key.kind === "personal" ? "api-keys" : "agent-keys"}
            >
              {keyName(key)}
            </Link>
          </TextLink>{" "}
          {t(
            key.lifetime_applied_at
              ? "home.todo.keyLifetimeApplied"
              : "home.todo.keyExpires",
            {
              when: formatRelativeTime(key.expires_at ?? "", locale, now, {
                future: true,
                inSentence: true,
              }),
            },
          )}
        </Fragment>
      )),
      link: (
        <Link to="/account" hash="api-keys">
          {t("home.todo.toKeys")}
        </Link>
      ),
    });
  }

  // An older API does not say which can be linked, and offers none here.
  const unlinked = (linked.data?.linkable_providers ?? []).filter((provider) =>
    linked.data?.items.every(
      (account) =>
        account.provider !== provider || account.status === "revoked",
    ),
  );
  if (unlinked.length > 0)
    todos.push({
      id: "unlinked",
      title: t("home.todo.unlinked", {
        services: unlinked
          .map((provider) => LINK_SERVICE[provider].name)
          .join(", "),
      }),
      note: unlinked
        .map((provider) => t(LINK_SERVICE[provider].use))
        .join(" · "),
      link: (
        <Link to="/account" hash="linked-accounts">
          {t("home.todo.toLink")}
        </Link>
      ),
    });

  const mentions = limits.isError
    ? undefined
    : limits.data?.usage.mentions_waiting;
  if (mentions && mentions.count > 0)
    todos.push({
      id: "mentions",
      title: t("home.mentionsWaiting.title"),
      note: t(
        mentions.count === 1
          ? "home.mentionsWaiting.body.one"
          : "home.mentionsWaiting.body",
        {
          count: format.count(mentions.count),
          since: mentions.oldest_received_at
            ? formatRelativeTime(mentions.oldest_received_at, locale, now, {
                inSentence: true,
              })
            : "",
        },
      ),
      link: <Link to="/agents">{t("home.todo.toAgents")}</Link>,
    });

  const reads: readonly Read[] = [
    ...waits.reads,
    administered,
    slackActions,
    slackApprovals.read,
    skills,
    egressRead,
    limits,
    keys,
    linked,
    overdue.read,
    installation,
    connections,
    costs,
    alerts,
    ...budgets,
  ];

  return {
    todos,
    /** Reads that failed, to say so and to ask again. */
    unread: reads.filter(failedRead),
    /** Some read has not answered yet. */
    pending: reads.some((read) => read.isLoading),
    /** A list went on past the page read, so there may be more. */
    morePages: {
      sessions: waits.partial,
      agents: !!slackActions.data?.more,
    },
    settled: waits.settled && !slackActions.isLoading && !keys.isLoading,
  };
}

type HomeTodoList = ReturnType<typeof useHomeTodos>;

/**
 * The count beside the to-dos: none while reading, and "3+" where a read
 * failed or stopped short.
 */
export function todoCount({
  todos,
  unread,
  pending,
  morePages,
}: HomeTodoList): number | string | undefined {
  if (pending || todos.length === 0) return undefined;
  return unread.length > 0 || morePages.sessions || morePages.agents
    ? `${todos.length}+`
    : todos.length;
}

/** The to-do list, and where the viewer's own requests are answered. */
export function HomeTodos({ list }: { readonly list: HomeTodoList }) {
  const { t } = useI18n();
  const inbox = useInboxCount();
  const { todos, unread, pending, morePages } = list;
  const complete = !morePages.sessions && !morePages.agents;
  return (
    <Section
      className="min-w-0"
      title={t("home.todo.title")}
      badge={
        <ItemCount
          count={todoCount(list)}
          countLabel={undefined}
          tone="attention"
        />
      }
    >
      <ul
        aria-label={t("home.todo.title")}
        className="m-0 list-none divide-y divide-border border-border border-t p-0"
      >
        {todos.map((todo) => (
          <li key={todo.id} className="grid min-w-0 gap-1 py-3">
            <Text className="font-medium">{todo.title}</Text>
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <Text variant="meta" className="[overflow-wrap:anywhere]">
                {todo.note}
              </Text>
              <MoreLink asChild size="control" arrow>
                {todo.link}
              </MoreLink>
            </div>
          </li>
        ))}
        {/* Nothing to do is said only once every list was read whole. */}
        {todos.length === 0 && unread.length === 0 && complete ? (
          <li className="py-3">
            <Text variant="meta">
              {t(pending ? "home.todo.checking" : "home.todo.empty")}
            </Text>
          </li>
        ) : null}
        {morePages.sessions ? (
          <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-3">
            <Text variant="meta">{t("home.todo.moreSessions")}</Text>
            <MoreLink asChild size="control" arrow>
              <Link to="/sessions" search={{ status: "needs_input" }}>
                {t("home.todo.toSessions")}
              </Link>
            </MoreLink>
          </li>
        ) : null}
        {morePages.agents ? (
          <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-3">
            <Text variant="meta">{t("home.todo.moreAgents")}</Text>
            <MoreLink asChild size="control" arrow>
              <Link to="/agents">{t("home.todo.toAgents")}</Link>
            </MoreLink>
          </li>
        ) : null}
      </ul>
      {unread[0] ? (
        <LoadFailure
          kept={true}
          error={unread[0].error}
          stale={t("home.todo.unread")}
          onRetry={() => {
            for (const read of unread) void read.refetch();
          }}
        />
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[var(--werft-radius-control)] bg-surface-sunken px-3 py-2.5">
        <Text variant="meta">
          {inbox === undefined
            ? t("home.todo.mine")
            : t("home.todo.mineCount", {
                count: `${inbox.count}${inbox.more ? "+" : ""}`,
              })}
        </Text>
        <MoreLink asChild size="control" arrow>
          <Link to="/inbox">{t("home.todo.toInbox")}</Link>
        </MoreLink>
      </div>
    </Section>
  );
}
