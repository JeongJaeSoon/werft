import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type {
  AgentListItem,
  AgentSlackAction,
  ApiKeyView,
} from "@werft-ai/contracts";
import {
  apiKeysQuery,
  linkedAccountsQuery,
  shadowDayResultsQuery,
} from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  formatElapsed,
  formatRelativeTime,
  ItemCount,
  MoreLink,
  Section,
  StatusDot,
  Text,
} from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { cloneElement, type ReactElement, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  agentSlackActionsQuery,
  agentSummariesQuery,
  scopedKey,
} from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import {
  ownerlessAgentsQuery,
  useOwnerlessAttention,
} from "../components/agent-ownerless.tsx";
import { useInstallationStatusRead } from "../components/installation-notices.tsx";
import { failedRead, LoadFailure } from "../components/load-failure.tsx";
import {
  SLACK_APPROVALS_PATH,
  useSlackApprovals,
} from "../components/slack-approvals.tsx";
import { useSlackOverduePurges } from "../components/slack-overdue-purges.tsx";
import { responseServersQuery } from "../components/unanswered-agents.tsx";
import { knownCodeLabel, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { expiryState } from "./api-keys.tsx";
import {
  openEgressRequestsQuery,
  useOpenEgressRequestCount,
} from "./egress-allow-requests-data.ts";
import {
  overviewQuery,
  useAgentMonths,
  useOverviewReader,
} from "./home-overview.ts";
import { settingsConnectionsQuery } from "./settings-entries.tsx";
import { skillsQuery, usePendingSkillCount } from "./skills-data.ts";

// GET /v1/agents' cap on `ids` (contracts AGENT_IDS_MAX); this app imports
// no contracts values.
const NAMED_AGENTS_MAX = 100;
const NAMES_SHOWN = 3;
const ROWS_SHOWN = 4;
const LINK_SERVICE = {
  slack: { name: "Slack", use: "linked.use.slack" },
  github: { name: "GitHub", use: "linked.use.github" },
} as const;

export interface Todo {
  readonly id: string;
  /** Work has stopped over it, rather than waits. */
  readonly stopped: boolean;
  readonly title: string;
  readonly note: string;
  readonly link: ReactElement<{ className?: string }>;
}

/** What of a read says whether a to-do can be trusted to be absent. */
interface Read {
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly error: unknown;
  readonly refetch: () => unknown;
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

function byAgent<T extends { readonly agent: { readonly id: string } }>(
  items: readonly T[],
): T[][] {
  const agents = new Map<string, T[]>();
  for (const item of items)
    agents.set(item.agent.id, [...(agents.get(item.agent.id) ?? []), item]);
  return [...agents.values()];
}

/**
 * What waits on whoever looks after the workspace or some of its agents, one
 * row per kind, what has stopped first.
 */
export function useHomeTodos(now: number) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const { reader, administered } = useOverviewReader();
  const owner = reader === "owner";
  const managesAgents = useHasPermission("agent.manage");
  const overview = useQuery({
    ...overviewQuery(client, now),
    enabled: owner || reader === "agent_admin",
  });
  const slackActions = useQuery({
    ...agentSlackActionsQuery(client),
    enabled: managesAgents || reader === "agent_admin",
  });
  const slackApprovals = useSlackApprovals();
  const pendingSkills = usePendingSkillCount();
  const egress = useOpenEgressRequestCount();
  // The same reads as the two counts, for whether they answered.
  const manages = useHasPermission("workspace.manage");
  const skills = useQuery(skillsQuery(client, manages));
  const egressRead = useQuery(openEgressRequestsQuery(client, manages));
  const overdue = useSlackOverduePurges();
  const installation = useInstallationStatusRead();
  const installs = useHasPermission("installation.settings.manage");
  const connections = useQuery(settingsConnectionsQuery(client, installs));
  const servers = useQuery({
    ...responseServersQuery(client),
    enabled: installs,
    retry: false,
  });
  const ownerless = useOwnerlessAttention().count;
  const ownerlessAgents = useQuery({
    ...ownerlessAgentsQuery(client),
    enabled: ownerless > 0,
  });
  const dayResults = useQuery(shadowDayResultsQuery(client));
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
  const named = [
    ...new Set(expiring.flatMap((key) => (key.agent_id ? [key.agent_id] : []))),
  ].slice(0, NAMED_AGENTS_MAX);
  const agents = useQuery({
    ...agentSummariesQuery(client, named),
    enabled: managesAgents && named.length > 0,
  });
  // Only this read tells of a call too large for what was left of a budget:
  // the use alone still shows room. The server lists the reader's own.
  const alerts = useQuery({
    queryKey: scopedKey(client, "agent-budget-alerts"),
    queryFn: async () =>
      (await unwrap(client.GET("/v1/agent-budget-alerts"))).items,
    retry: false,
  });
  // The agents shown worked last; one past a line of its budget may not have.
  const shown = overview.data?.agents.map(({ agent }) => agent) ?? [];
  const budgets = useAgentMonths(owner, [
    ...shown,
    ...(alerts.data ?? [])
      .filter(({ agent_id }) => shown.every(({ id }) => id !== agent_id))
      .map((alert) => ({ id: alert.agent_id, name: alert.agent_name })),
  ]);

  const counted = (one: MessageKey, many: MessageKey, count: number) =>
    t(count === 1 ? one : many, { count });
  /** The first few names, then how many more there are. */
  const namesOf = (names: readonly string[], total = names.length) =>
    [
      ...names.slice(0, NAMES_SHOWN),
      ...(total > NAMES_SHOWN
        ? [t("home.todo.moreNames", { count: total - NAMES_SHOWN })]
        : []),
    ].join(" · ");

  const todos: Todo[] = [];

  // A legal deadline already passed leads the list.
  for (const line of overdue.lines)
    todos.push({
      id: `slack-overdue:${line.id}`,
      stopped: true,
      title: line.title,
      note: line.note,
      link: <Link to="/settings/workspace/integrations/slack" />,
    });

  const keyTrouble =
    manages && !installation.isError
      ? installation.data?.key_service_trouble
      : undefined;
  if (keyTrouble)
    todos.push({
      id: "key-service",
      stopped: true,
      title: t("home.todo.keyService"),
      note: t("home.todo.keyServiceSince", {
        since: formatRelativeTime(keyTrouble.since, locale, now, {
          inSentence: true,
        }),
      }),
      link: <Link to="/settings/workspace/model-connections" />,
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
      stopped: true,
      title: t(
        key === undefined ? "home.todo.modelsRefused" : "home.todo.keyRefused",
      ),
      note: [
        id,
        ...(key === undefined
          ? [said.map((refusal) => refusal.model).join(", ")]
          : []),
        t("settings.connections.refused.since", {
          since: formatRelativeTime(since, locale, now, { inSentence: true }),
        }),
      ].join(" · "),
      link: <Link to="/settings/workspace/model-connections" />,
    });
  }

  const unanswered = servers.isError ? undefined : servers.data?.unanswered;
  if (unanswered)
    todos.push({
      id: "unanswered",
      stopped: true,
      title: t("conversationRuntimes.unanswered.title"),
      note: namesOf(unanswered.agents.map((agent) => agent.name)),
      link: <Link to="/settings/workspace/conversation-runtimes" />,
    });

  for (const routines of byAgent(
    overview.isError ? [] : (overview.data?.stopped_routines ?? []),
  )) {
    const [first] = routines;
    if (!first) continue;
    const reasons = [...new Set(routines.map((one) => one.paused_reason))];
    todos.push({
      id: `routines:${first.agent.id}`,
      stopped: true,
      title: counted(
        "home.todo.routines.one",
        "home.todo.routines",
        routines.length,
      ),
      note: [
        namesOf(routines.map((routine) => routine.name)),
        first.agent.name,
        // Several reasons are told on the tab, each at its routine.
        ...(reasons.length === 1 && reasons[0]
          ? [knownCodeLabel(t, "home.todo.routineStopped", reasons[0])]
          : []),
      ].join(" · "),
      link: (
        <Link
          to="/agents/$id"
          params={{ id: first.agent.id }}
          search={{ tab: "routines" }}
        />
      ),
    });
  }

  for (const { id, name, limit, usage } of budgets.months) {
    const used = usage.cost_usd;
    const alert = alerts.data?.find((alert) => alert.agent_id === id);
    const stopped = used.stopped || alert?.percent === 100;
    // Refused for a call's size: the use, read since, may have reached the line.
    const short =
      alert?.short === true &&
      !(alert.percent === 100 ? used.stopped : used.agent_stopped);
    // An agent with a budget of 0 waits for one; it has not used one up.
    if (limit.cost_usd === 0 || !(stopped || short || used.agent_stopped))
      continue;
    const spent = used.spent + used.reserved;
    const since = Date.parse(usage.period_start);
    // The month's pace so far, carried to what is left of the limit.
    const out = new Date(
      now + ((limit.cost_usd - spent) / spent) * (now - since),
    );
    todos.push({
      id: `budget:${id}`,
      stopped,
      title: t(
        short
          ? "home.todo.budgetShort"
          : stopped
            ? "home.todo.budgetOut"
            : "home.todo.budgetStopped",
        { agent: name, percent: Math.floor((spent / limit.cost_usd) * 100) },
      ),
      note: short
        ? t(
            stopped
              ? "home.todo.budgetShortNote"
              : "home.todo.budgetStoppedShortNote",
          )
        : stopped || spent <= 0
          ? t("home.todo.budgetOutNote")
          : t("home.todo.budgetPace", {
              date: new Intl.DateTimeFormat(locale, {
                month: "long",
                day: "numeric",
              }).format(out),
            }),
      link: owner ? (
        <Link to="/operations/limits" />
      ) : (
        <Link
          to="/agents/$id"
          params={{ id }}
          search={{ tab: "settings" }}
          hash="set-budget"
        />
      ),
    });
  }

  const waits = overview.isError ? undefined : overview.data?.long_waits;
  if (waits && waits.sessions > 0) {
    const others = waits.people.length - NAMES_SHOWN;
    todos.push({
      id: "long-waits",
      stopped: false,
      title: counted(
        "home.todo.longWaits.one",
        "home.todo.longWaits",
        waits.sessions,
      ),
      note: [
        ...waits.people
          .slice(0, NAMES_SHOWN)
          .map(
            (person) =>
              `${person.display_name ?? t("home.overview.unknown")} ${person.sessions}`,
          ),
        ...(others > 0 ? [t("home.todo.morePeople", { count: others })] : []),
        ...(waits.oldest_at
          ? [
              t("home.todo.longest", {
                age: formatElapsed(waits.oldest_at, locale, now),
              }),
            ]
          : []),
      ].join(" · "),
      link: (
        <Link
          to="/sessions"
          search={{
            pick: "waiting",
            ...(owner ? {} : { relation: "administered" }),
          }}
        />
      ),
    });
  }

  // A failed refetch keeps the old page, which may name fixed agents.
  const slack =
    slackActions.data && !slackActions.isError ? slackActions.data.items : [];
  for (const asks of slackAsks(slack)) {
    const [first] = asks;
    if (!first) continue;
    const { agent, action } = first;
    const names = namesOf(asks.map((ask) => ask.agent.name));
    const reason = knownCodeLabel(t, "agents.slackAction", action);
    todos.push({
      id: `slack:${action}:${agent.id}`,
      stopped: action === "events_failed" || action === "reinstall",
      title:
        action === "channel_pending"
          ? counted(
              "home.todo.channels.one",
              "home.todo.channels",
              asks.reduce(
                (sum, ask) =>
                  sum + (ask.agent.summary?.pending_channel_count || 1),
                0,
              ),
            )
          : asks.length === 1
            ? t("home.todo.slack", { reason })
            : t("home.todo.slackMany", { reason, count: asks.length }),
      note: `${names} · ${knownCodeLabel(t, "home.todo.effect", action, {
        agent: agent.name,
      })}`,
      link:
        asks.length > 1 ? (
          <Link to="/agents" />
        ) : action === "managing_channel_unset" ? (
          // The managing channel is the team's, so its fix is on the team's page.
          <Link
            to="/members/teams/$teamId"
            params={{ teamId: agent.managing_team_id }}
          />
        ) : (
          <Link
            to="/agents/$id"
            params={{ id: agent.id }}
            search={{ tab: "slack" }}
          />
        ),
    });
  }

  if (slackApprovals.approvals && slackApprovals.left > 0)
    todos.push({
      id: "slack-approvals",
      stopped: false,
      title: counted(
        "home.todo.approvals.one",
        "home.todo.approvals",
        slackApprovals.left,
      ),
      note: namesOf(
        slackApprovals.approvals.items
          .filter((app) => app.state !== "approved")
          .map((app) => app.agent.name),
        slackApprovals.left,
      ),
      link: <Link to={SLACK_APPROVALS_PATH} />,
    });

  for (const result of dayResults.isError ? [] : (dayResults.data?.items ?? []))
    todos.push({
      id: `day-result:${result.agent_id}`,
      stopped: false,
      title: t("home.todo.dayResult", { agent: result.name }),
      note: t("home.todo.dayResultNote", {
        judged: result.judged,
        speak: result.would_speak,
      }),
      link: (
        <Link
          to="/agents/$id"
          params={{ id: result.agent_id }}
          search={{ tab: "slack" }}
        />
      ),
    });

  if (egress > 0)
    todos.push({
      id: "egress",
      stopped: false,
      title: counted("home.todo.egress.one", "home.todo.egress", egress),
      note: t("home.todo.egressNote"),
      link: (
        <Link
          to="/settings/workspace/network-access"
          search={{ tab: "requests" }}
        />
      ),
    });

  if (ownerless > 0)
    todos.push({
      id: "ownerless",
      stopped: false,
      title: counted(
        "home.todo.ownerless.one",
        "home.todo.ownerless",
        ownerless,
      ),
      note: namesOf(
        (ownerlessAgents.data?.items ?? []).map(({ agent }) => agent.name),
        ownerless,
      ),
      link: <Link to="/agents/ownerless" />,
    });

  if (pendingSkills > 0)
    todos.push({
      id: "skills",
      stopped: false,
      title: t("skills.home.title", { count: pendingSkills }),
      note: t("skills.home.note"),
      link: <Link to="/settings/workspace/skills" />,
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
      stopped: false,
      title: t("home.todo.keys", { count: expiring.length }),
      note: expiring
        .map(
          (key) =>
            `${keyName(key)} ${t(
              key.lifetime_applied_at
                ? "home.todo.keyLifetimeApplied"
                : "home.todo.keyExpires",
              {
                when: formatRelativeTime(key.expires_at ?? "", locale, now, {
                  future: true,
                  inSentence: true,
                }),
              },
            )}`,
        )
        .join(" · "),
      link: (
        <Link
          to="/account"
          hash={
            expiring.some((key) => key.kind === "personal")
              ? "api-keys"
              : "agent-keys"
          }
        />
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
      stopped: false,
      title: t("home.todo.unlinked", {
        services: unlinked
          .map((provider) => LINK_SERVICE[provider].name)
          .join(", "),
      }),
      note: unlinked
        .map((provider) => t(LINK_SERVICE[provider].use))
        .join(" · "),
      link: <Link to="/account" hash="linked-accounts" />,
    });

  const reads: readonly Read[] = [
    administered,
    overview,
    slackActions,
    slackApprovals.read,
    skills,
    egressRead,
    keys,
    linked,
    overdue.read,
    installation,
    connections,
    servers,
    ownerlessAgents,
    dayResults,
    alerts,
    ...budgets.reads,
  ];

  return {
    todos: [
      ...todos.filter((todo) => todo.stopped),
      ...todos.filter((todo) => !todo.stopped),
    ],
    /** Reads that failed, to say so and to ask again. */
    unread: reads.filter(failedRead),
    /** Some read has not answered yet. */
    pending: reads.some((read) => read.isLoading),
    /** The agents went on past the page read, so there may be more. */
    moreAgents: !!slackActions.data?.more,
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
  moreAgents,
}: HomeTodoList): number | string | undefined {
  if (pending || todos.length === 0) return undefined;
  return unread.length > 0 || moreAgents ? `${todos.length}+` : todos.length;
}

export function HomeTodos({ list }: { readonly list: HomeTodoList }) {
  const { t } = useI18n();
  const { todos, unread, pending, moreAgents } = list;
  const [open, setOpen] = useState(false);
  const rows = useRef<HTMLUListElement>(null);
  // A button in the place of one row would hide no less than it takes.
  const shown =
    open || todos.length === ROWS_SHOWN + 1
      ? todos
      : todos.slice(0, ROWS_SHOWN);
  const left = todos.length - shown.length;
  const more = () => {
    flushSync(() => setOpen(true));
    rows.current?.querySelectorAll("a")[ROWS_SHOWN]?.focus();
  };
  return (
    <Section
      className="min-w-0"
      title={t("home.todo.title")}
      badge={<ItemCount count={todoCount(list)} countLabel={undefined} />}
    >
      {todos.length > 0 ? (
        <ul
          ref={rows}
          aria-label={t("home.todo.title")}
          className="m-0 list-none border-t p-0"
        >
          {shown.map((todo) => (
            <li key={todo.id} className="border-b">
              {cloneElement(
                todo.link,
                {
                  className:
                    "grid min-h-(--werft-row-min-height) grid-cols-[minmax(0,1fr)_--spacing(4)] items-center gap-x-3 gap-y-0.5 py-3 text-inherit no-underline hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2 md:grid-cols-[minmax(0,32fr)_minmax(0,68fr)_--spacing(4)] md:gap-x-6 md:py-2",
                },
                <span
                  key="title"
                  className="flex min-w-0 items-baseline gap-2 text-pretty break-keep font-medium [overflow-wrap:anywhere]"
                >
                  <StatusDot
                    status={todo.stopped ? "failed" : "wait"}
                    className="-translate-y-px"
                  />
                  <span className="min-w-0">
                    <span className="sr-only">
                      {t(
                        todo.stopped ? "home.todo.stopped" : "home.todo.waits",
                      )}{" "}
                    </span>
                    {todo.title}
                  </span>
                </span>,
                <Text
                  key="note"
                  as="span"
                  variant="sub"
                  className="col-start-1 text-pretty break-keep pl-4 [overflow-wrap:anywhere] md:col-start-2 md:pl-0"
                >
                  {todo.note}
                </Text>,
                <ChevronRight
                  key="go"
                  aria-hidden="true"
                  className="size-4 text-subtle-foreground max-md:col-start-2 max-md:row-span-2 max-md:row-start-1"
                />,
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {left > 0 ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-3 max-md:min-h-11 max-md:w-full"
          onClick={more}
        >
          {t("home.todo.more", { count: left })}
        </Button>
      ) : null}
      {/* Nothing to do is said only once every list was read whole. */}
      {todos.length === 0 && unread.length === 0 && !moreAgents ? (
        <Text variant="sub">
          {t(pending ? "home.todo.checking" : "home.todo.empty")}
        </Text>
      ) : null}
      {moreAgents ? (
        <div className="mt-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <Text variant="meta">{t("home.todo.moreAgents")}</Text>
          <MoreLink asChild size="control" arrow>
            <Link to="/agents">{t("home.agents.all")}</Link>
          </MoreLink>
        </div>
      ) : null}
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
    </Section>
  );
}
