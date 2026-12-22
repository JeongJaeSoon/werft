import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type {
  AgentBudgetLimitResponse,
  AgentListItem,
  AgentSlackAction,
  ApiKeyView,
  UsageBreakdownResponse,
} from "@werft-ai/contracts";
import {
  apiKeysQuery,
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
import { useInboxCount } from "../components/work-nav.tsx";
import { knownCodeLabel, useI18n } from "../i18n/i18n.tsx";
import { objectParticle, subjectParticle } from "../i18n/korean-particle.ts";
import { expiryState } from "./api-keys.tsx";
import { useOpenEgressRequestCount } from "./egress-allow-requests-data.ts";
import { useInstallationLimits } from "./execution-now.tsx";
import { usePendingSkillCount } from "./skills-data.ts";
import { usagePeriod } from "./usage.tsx";

// GET /v1/agents' cap on `ids` (contracts AGENT_IDS_MAX); this app imports
// no contracts values.
const NAMED_AGENTS_MAX = 100;
const STALE_WAIT_MS = 30 * 60 * 1000;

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
export function useWaits(now: number) {
  const { client } = useWerft();
  const waiting = useQuery(waitingSessionsQuery(client));
  // A failed refetch keeps the old page in data, so it must have succeeded.
  const complete = waiting.isSuccess && waiting.data.next_cursor === null;
  return useQueries({
    queries: (waiting.data?.items ?? []).map((session) =>
      pendingRequestsQuery(client, session.id),
    ),
    combine: (lists) => {
      const settled =
        !waiting.isLoading && lists.every((list) => !list.isLoading);
      if (!complete || !lists.every((list) => list.isSuccess))
        return { settled, known: false as const };
      const staleBefore = new Date(now - STALE_WAIT_MS).toISOString();
      const firsts = lists.flatMap((list) => {
        const first = (list.data?.items ?? [])
          .map((request) => request.created_at)
          .sort()[0];
        return first ? [first] : [];
      });
      return {
        settled,
        known: true as const,
        oldest: firsts.sort()[0],
        stale: firsts.filter((at) => at < staleBefore).length,
      };
    },
  });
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
 * What waits on whoever looks after the workspace, one row per kind, and the
 * stored output size, which asks for nothing.
 */
export function useHomeTodos(now: number) {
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
  const pendingSkills = usePendingSkillCount();
  const egress = useOpenEgressRequestCount();
  const limits = useInstallationLimits(operator);
  const waits = useWaits(now);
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
  // A budget is read by workspace admins and the agent's admins alone.
  const budgetAgents = costs.isError
    ? []
    : (costs.data?.rows.flatMap((row) =>
        row.key !== null &&
        (role === "admin" ||
          administered.data?.items.some((agent) => agent.id === row.key))
          ? [{ id: row.key, name: row.label ?? row.key }]
          : [],
      ) ?? []);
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
    for (const part of ["cost_usd", "tokens"] as const) {
      const limit = data.limit[part];
      const used = data.usage[part];
      if (limit === null || !(used.stopped || used.agent_stopped)) continue;
      const spent = used.spent + used.reserved;
      const since = Date.parse(data.usage.period_start);
      // The month's pace so far, carried to what is left of the limit.
      const out = new Date(now + ((limit - spent) / spent) * (now - since));
      todos.push({
        id: `budget:${agent.id}`,
        title: t(
          used.stopped ? "home.todo.budgetOut" : "home.todo.budgetStopped",
          {
            agent:
              locale === "ko"
                ? `${agent.name}${subjectParticle(agent.name)}`
                : agent.name,
            percent: limit > 0 ? Math.floor((spent / limit) * 100) : 100,
          },
        ),
        note:
          used.stopped || spent <= 0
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
      break;
    }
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
        <Link to="/settings/workspace/network-access">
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
              to={
                key.kind === "personal"
                  ? "/settings/api-keys"
                  : "/settings/api-keys/agents"
              }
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
      link: <Link to="/settings/api-keys">{t("home.todo.toKeys")}</Link>,
    });
  }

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

  const outputs = limits.isError ? undefined : limits.data?.usage.outputs;
  return {
    todos,
    storage: outputs
      ? outputs.complete
        ? format.bytes(outputs.used_bytes)
        : t("home.todo.atLeast", { value: format.bytes(outputs.used_bytes) })
      : undefined,
    privateChannels: [slackActions.data, agents.data],
    settled: waits.settled && !slackActions.isLoading && !keys.isLoading,
  };
}

/** The to-do list, and where the viewer's own requests are answered. */
export function HomeTodos({
  todos,
  storage,
}: {
  readonly todos: readonly Todo[];
  readonly storage: string | undefined;
}) {
  const { t } = useI18n();
  const inbox = useInboxCount();
  return (
    <Section
      className="min-w-0"
      title={t("home.todo.title")}
      badge={
        <ItemCount
          count={todos.length > 0 ? todos.length : undefined}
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
        {storage === undefined ? null : (
          <li className="grid min-w-0 gap-1 py-3">
            <Text className="font-medium">{t("home.todo.storage")}</Text>
            <Text variant="meta">{storage}</Text>
          </li>
        )}
        {todos.length === 0 && storage === undefined ? (
          <li className="py-3">
            <Text variant="meta">{t("home.todo.empty")}</Text>
          </li>
        ) : null}
      </ul>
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
