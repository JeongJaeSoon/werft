import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { isApiError, unwrap } from "@werft-ai/client";
import type { AgentDetail, SessionSummary } from "@werft-ai/contracts";
import {
  agentSessionsQuery,
  queryKeysOf,
  usageAgentCostsQuery,
} from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  costWithUnknownPrice,
  OPERATIONS_MESSAGES,
  shortSessionId,
  useMinute,
} from "@werft-ai/react/components";
import {
  Badge,
  Card,
  EmptyState,
  formatElapsed,
  IconTile,
  KeyValueList,
  MoreLink,
  RowLines,
  RowLink,
  RowList,
  RowListItem,
  Section,
  Skeleton,
  StatCard,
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
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { MemberPhoto } from "../../components/agent-avatar.tsx";
import { useAgentManagers } from "../../components/agent-manager-names.ts";
import { GitHubTileMark, SlackMark } from "../../components/brand-marks.tsx";
import { homeChannelText } from "../../components/channel-text.ts";
import { LoadFailure } from "../../components/load-failure.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { useWaits } from "../now-figures.tsx";
import { useSessionRowStatus, WaitWords } from "../session-overview.tsx";
import { sessionCountsQuery } from "../sessions.tsx";
import { usagePeriod, usageSummaryQuery } from "../usage.tsx";
import {
  githubAppState,
  useGitHubSettings,
} from "../workspace-github-access.tsx";
import { budgetPercentOf, useAgentBudget } from "./budget.tsx";
import { agentGitHubQuery } from "./github-activity.ts";
import {
  slackIdentitiesQuery,
  useSlackBindings,
  useSlackChannelNames,
  useSlackHome,
} from "./slack/queries.ts";
import { agentUsageQuery } from "./usable-by.tsx";

export function OverviewTab({
  detail,
  menu,
}: {
  readonly detail: AgentDetail;
  /** The way to the agent's other pages, on a phone. */
  readonly menu: ReactNode;
}) {
  const { agent } = detail;
  return (
    <>
      <Figures agentId={agent.id} />
      <SpokeFirst agentId={agent.id} />
      <div className="grid grid-cols-1 items-start gap-8 @3xl:grid-cols-2 @3xl:gap-x-(--werft-column-gap) talk-beside:grid-cols-[calc(var(--werft-line-side)-var(--werft-column-gap))_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-8">
          <NewestSessions agentId={agent.id} />
          {menu}
        </div>
        <div className="werft-side flex min-w-0 flex-col gap-8 self-stretch">
          <People agent={agent} />
          <Connections agentId={agent.id} />
        </div>
      </div>
    </>
  );
}

/** A figure, nothing yet while it loads, or why there is none. */
type Reading = string | { readonly missing: string } | undefined;

/**
 * What runs, what waits and what it cost, each opening the list it counts.
 * The counts hold only the sessions the viewer may read, as the list does.
 */
function Figures({ agentId }: { readonly agentId: string }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const now = useMinute(true);
  const waits = useWaits(agentId);
  const counts = useQuery(sessionCountsQuery(client, { agent_id: agentId }));
  const count = (status: "running" | "needs_input"): Reading =>
    counts.isError
      ? { missing: t("agents.cards.unavailable") }
      : counts.data && String(counts.data.counts[status]);
  return (
    <ul
      aria-label={t("agent.glance.label")}
      // The last card starts where what stands on the right below it does.
      className="m-0 grid list-none grid-cols-2 items-stretch gap-4 p-0 @3xl:grid-cols-3 @3xl:gap-x-(--werft-column-gap) talk-beside:grid-cols-[repeat(2,calc((var(--werft-line-side)_-_2_*_var(--werft-column-gap))/2))_minmax(0,1fr)] [&>:last-child]:col-span-2 @3xl:[&>:last-child]:col-span-1"
    >
      <Figure
        label={t("agent.glance.running")}
        value={count("running")}
        link={
          <Link
            to="/sessions"
            search={{ status: "running", agent_id: agentId }}
          />
        }
      />
      <Figure
        label={t("agent.glance.waiting")}
        value={count("needs_input")}
        note={
          waits.oldest ? (
            <span className="text-(color:--werft-tone-attention-fg)">
              {t("home.now.oldest", {
                age: formatElapsed(waits.oldest, locale, now),
              })}
            </span>
          ) : undefined
        }
        link={
          <Link
            to="/sessions"
            search={{ status: "needs_input", agent_id: agentId }}
          />
        }
      />
      <MonthCost agentId={agentId} />
    </ul>
  );
}

/**
 * The agent's cost over the last 30 days, sessions and conversations, as the
 * agent list tells it. Who may read it depends on whether the viewer manages
 * this agent, which the role alone does not tell, so the server decides: it
 * leaves the agent out. The usage summary says how whole the sessions' part is.
 */
function MonthCost({ agentId }: { readonly agentId: string }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const { since, until } = usagePeriod(30);
  const { data } = useQuery(
    usageSummaryQuery(client, "agent", since, { until, agentId }),
  );
  const costs = useQuery(usageAgentCostsQuery(client, [agentId]));
  const micros = costs.data?.items.find(
    (item) => item.agent_id === agentId,
  )?.cost_micros;
  // Readers of the budget only; anyone else keeps the plain note.
  const budget = useAgentBudget(agentId).data;
  const share = budget
    ? budgetPercentOf(budget.usage.cost_usd.spent, budget.limit.cost_usd)
    : null;
  return (
    <Figure
      label={t("agent.glance.cost")}
      badge={<Badge variant="gray">{t("usage.kpi.estimated")}</Badge>}
      value={
        costs.isPending
          ? undefined
          : costs.isError || micros === undefined
            ? {
                missing: t(
                  costs.isError
                    ? "agents.cards.unavailable"
                    : "agent.glance.costWithheld",
                ),
              }
            : costWithUnknownPrice(
                OPERATIONS_MESSAGES[locale],
                micros / 1_000_000,
                data?.unknown_price?.call_count ?? 0,
              )
      }
      // A partial sum must not pass for the whole spend.
      flag={
        data && !data.cost_complete ? (
          <Badge variant="amber">{t("agent.glance.costPartial")}</Badge>
        ) : null
      }
      note={[
        data
          ? t("agent.glance.costNote", { count: data.session_count })
          : t("agent.glance.costOf"),
        share !== null && t("agentBudget.ofMonth", { percent: share }),
      ]
        .filter(Boolean)
        .join(" · ")}
      link={
        <Link to="/operations/usage" search={{ days: 30, agent_id: agentId }} />
      }
    />
  );
}

function Figure({
  label,
  badge,
  value,
  flag,
  note,
  link,
}: {
  readonly label: string;
  readonly badge?: ReactNode;
  readonly value: Reading;
  /** A Badge drawn after the figure, about the figure itself. */
  readonly flag?: ReactNode;
  readonly note?: ReactNode;
  /** The screen that lists what the figure counts; none for a missing one. */
  readonly link: ReactElement<{ className?: string; children?: ReactNode }>;
}) {
  const { t } = useI18n();
  const missing = typeof value === "object" ? value.missing : null;
  const card = (
    <StatCard
      className={missing === null ? "h-full hover:bg-hover" : "h-full"}
      label={label}
      badge={badge}
      value={
        value === undefined ? (
          <Skeleton lines={1} label={t("status.loading.title")} />
        ) : typeof value === "object" ? (
          // A screen reader hears the reason under it instead.
          <span aria-hidden="true">—</span>
        ) : (
          // A cost with calls of unknown price is longer than the card.
          <span className="inline-flex flex-wrap items-center gap-2 whitespace-normal">
            {value}
            {flag}
          </span>
        )
      }
      muted={missing !== null}
      description={missing ?? note}
    />
  );
  return (
    <li className="min-w-0">
      {missing === null
        ? cloneElement(
            link,
            {
              className:
                "block h-full rounded-card text-foreground no-underline",
            },
            card,
          )
        : card}
    </li>
  );
}

/** How what it said first was received; nothing for one in no channel. */
function SpokeFirst({ agentId }: { readonly agentId: string }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const { data } = useQuery({
    queryKey: [...queryKeysOf(client).agent(agentId), "spoke-first"],
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/spoke-first", {
          params: { path: { id: agentId } },
        }),
      ),
  });
  if (!data?.counts) return null;
  const { spoke_first, answered, quieted } = data.counts;
  const number = new Intl.NumberFormat(locale);
  return (
    <Text variant="sub" className="-mt-4">
      {t("agent.spokeFirst", {
        days: data.window_days,
        first: number.format(spoke_first),
        answered: number.format(answered),
        quieted: number.format(quieted),
      })}
    </Text>
  );
}

const shownTime = (session: SessionSummary) =>
  session.last_event_at ?? session.created_at;

/** The newest sessions created for this agent that the reader can see. */
function NewestSessions({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const sessions = useQuery(agentSessionsQuery(client, agentId));
  // By the time each row shows, which is not what the list is ordered by.
  const items =
    sessions.data &&
    [...sessions.data.items].sort(
      (a, b) => Date.parse(shownTime(b)) - Date.parse(shownTime(a)),
    );
  return (
    <Section
      className="min-w-0"
      title={t("agent.sessions.title")}
      actions={
        <MoreLink asChild size="control" arrow>
          <Link to="/sessions" search={{ agent_id: agentId }}>
            {t("agent.sessions.all")}
          </Link>
        </MoreLink>
      }
    >
      {sessions.error ? (
        <LoadFailure
          error={sessions.error}
          onRetry={() => void sessions.refetch()}
        />
      ) : !items ? (
        <Card>
          <Skeleton lines={3} label={t("status.loading.title")} />
        </Card>
      ) : items.length === 0 ? (
        <EmptyState framed size="sm" title={t("agent.sessions.empty")} />
      ) : (
        <TableContainer label={t("agent.sessions.title")} framed>
          <Table stackOnPhone={true} aria-label={t("agent.sessions.title")}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col" ratio={3}>
                  {t("sessionList.column.title")}
                </TableHead>
                <TableHead scope="col" variant="nowrap" ratio={1}>
                  {t("sessionList.column.status")}
                </TableHead>
                <TableHead scope="col" variant="nowrap" ratio={1}>
                  {t("agent.sessions.when")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((session) => (
                <RecentSession key={session.id} session={session} />
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Section>
  );
}

function RecentSession({ session }: { readonly session: SessionSummary }) {
  const { t, locale } = useI18n();
  const { dot, status, detail, wait } = useSessionRowStatus(
    session,
    useMinute(true),
  );
  const name =
    session.title ??
    (session.title_deleted_at
      ? t("session.sourceDeleted")
      : shortSessionId(session.id));
  const when = <TableTime value={shownTime(session)} locale={locale} />;
  return (
    <TableRow>
      <TableCell summary={when}>
        <Link
          to="/sessions/$id"
          params={{ id: session.id }}
          aria-label={t("sessionList.open", { name })}
          title={name}
          className="block truncate text-foreground hover:underline"
        >
          {name}
        </Link>
      </TableCell>
      <TableCell variant="nowrap" keepOnPhone={true}>
        <StatusText status={dot}>{status}</StatusText>
        <WaitWords wait={wait} />
        {detail}
      </TableCell>
      <TableCell variant="nowrap" className="text-subtle-foreground">
        {when}
      </TableCell>
    </TableRow>
  );
}

/**
 * Whose the agent is, who manages it and, to those who manage it, who may use
 * it: the permissions tab shows that to nobody else either.
 */
function People({ agent }: { readonly agent: AgentDetail["agent"] }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const manages = useManagesAgent();
  const usage = useQuery({
    ...agentUsageQuery(client, agent.id),
    enabled: manages,
  }).data;
  const managers = useAgentManagers(agent.id);
  return (
    <Section
      className="min-w-0"
      title={t("agent.people.title")}
      actions={
        <MoreLink asChild size="control" arrow>
          <Link
            to="/agents/$id"
            params={{ id: agent.id }}
            search={{ tab: "permissions" }}
            hash="acc-people"
            replace
          >
            {t("menu.people")}
          </Link>
        </MoreLink>
      }
    >
      <KeyValueList
        variant="grid"
        items={[
          {
            label: t("managingTeam.title"),
            value: agent.managing_team_name,
          },
          ...(managers.people.length === 0
            ? []
            : [
                {
                  label: t("agentAdmins.title"),
                  value: (
                    <span className="flex flex-wrap gap-x-4 gap-y-1">
                      {managers.people.map(({ name, photo }) => (
                        <span
                          key={name}
                          className="inline-flex min-w-0 items-center gap-2 *:first:size-5"
                        >
                          <MemberPhoto name={name} photo={photo} />
                          <span className="min-w-0">{name}</span>
                        </span>
                      ))}
                      {managers.more === 0 ? null : (
                        <span className="text-subtle-foreground">
                          {t("agent.people.more", { count: managers.more })}
                        </span>
                      )}
                    </span>
                  ),
                },
              ]),
          ...(usage === undefined
            ? []
            : [
                {
                  label: t("agentUsage.title"),
                  value: t(
                    usage.scope === "private"
                      ? "agentUsage.chosen"
                      : "agentUsage.workspace",
                  ),
                },
              ]),
        ].map((item) => ({
          ...item,
          value: (
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {item.value}
            </span>
          ),
        }))}
      />
    </Section>
  );
}

/** Where the agent is reached and where it works; each opens its own tab. */
function Connections({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const manages = useManagesAgent();
  const identities = useQuery(slackIdentitiesQuery(client, agentId));
  const installed =
    identities.data?.items.some((item) => item.status === "active") ?? false;
  // The channels the Slack tab lists: DMs are a binding too, but no channel.
  const slackBindings = useSlackBindings(agentId).data;
  const bindings = slackBindings?.items.filter(
    (row) => row.surface_kind !== "dm",
  );
  const home = bindings?.find((row) => row.home);
  const homeId = home?.external_surface_id;
  const channels = useSlackChannelNames(
    agentId,
    homeId ? [homeId] : [],
    installed,
  );
  const homeSaid = useSlackHome(agentId, home, installed);
  const homeText =
    homeId &&
    channels.data &&
    homeChannelText(t, channels.data.items, {
      id: homeId,
      isPrivate: home.surface_kind === "private_channel",
      archived: homeSaid?.archived === true,
    }).join(" ");
  const github = useQuery(agentGitHubQuery(client, agentId));
  const on = github.data?.enabled === true;
  const repositoryCount = github.data?.selected_repositories?.length ?? 0;
  const app = useGitHubSettings(manages && on).data;
  const appMissing = app !== undefined && githubAppState(app) === "pending";
  // The agent's settings, which its connections are, are not this reader's.
  if (
    isApiError(identities.error, "NOT_FOUND") ||
    isApiError(identities.error, "FORBIDDEN")
  ) {
    return null;
  }
  const unread = {
    dot: "idle",
    text: t("agents.cards.unavailable"),
  } as const;
  const rows = [
    {
      tab: "slack",
      name: "Slack",
      icon: SlackMark,
      read: identities,
      state: installed
        ? ({ dot: "done", text: t("slack.state.connected") } as const)
        : ({ dot: "wait", text: t("agent.connections.none") } as const),
      note: installed
        ? [
            bindings &&
              t("agent.connections.channels", {
                count:
                  bindings.length +
                  (slackBindings?.hidden_private_channels ?? 0),
              }),
            homeText,
          ]
        : [],
    },
    {
      tab: "github",
      name: "GitHub",
      icon: GitHubTileMark,
      read: github,
      state: appMissing
        ? ({ dot: "wait", text: t("agent.connections.none") } as const)
        : on
          ? ({ dot: "done", text: t("agentGitHub.state.on") } as const)
          : ({ dot: "idle", text: t("agent.connections.off") } as const),
      note:
        on && !appMissing && repositoryCount > 0
          ? [t("agent.connections.repositories", { count: repositoryCount })]
          : [],
    },
  ] as const;
  return (
    <Section className="min-w-0" title={t("agent.connections.title")}>
      <RowList
        variant="joined"
        framed={false}
        className="[&>li]:border-b [&>li]:px-0"
        aria-label={t("agent.connections.title")}
      >
        {rows.map(({ tab, name, icon, read, state, note }) => {
          const { dot, text } = read.isError ? unread : state;
          const meta = note.filter(Boolean).join(" · ");
          return (
            <RowListItem key={tab} opens={true}>
              <IconTile icon={icon} size="two-line" />
              <RowLines>
                <RowLink inset={true}>
                  <Link
                    to="/agents/$id"
                    params={{ id: agentId }}
                    search={{ tab }}
                    replace
                    className="font-medium text-foreground"
                  >
                    {name}
                  </Link>
                </RowLink>
                {meta ? (
                  <Text as="span" variant="meta">
                    {meta}
                  </Text>
                ) : null}
              </RowLines>
              {read.isPending ? (
                <Skeleton
                  className="h-4 w-16"
                  label={t("status.loading.title")}
                />
              ) : (
                <StatusText status={dot}>{text}</StatusText>
              )}
            </RowListItem>
          );
        })}
      </RowList>
    </Section>
  );
}
