import {
  keepPreviousData,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import {
  Link,
  Outlet,
  useNavigate,
  useRouterState,
  useSearch,
} from "@tanstack/react-router";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  CountSessionsResponse,
  ListTeamBudgetsResponse,
  MemberLimitsResponse,
  UsageBreakdownBy,
  UsageBreakdownResponse,
  UsageOutcomesResponse,
  UsagePeopleResponse,
  UsageSeriesQuery,
  UsageSeriesResponse,
  UsageSummaryScope,
  UsageToolCallsResponse,
  UsageToolsResponse,
} from "@werft-ai/contracts";
import { USAGE_SERIES_TOP_DEFAULT } from "@werft-ai/contracts";
import {
  privateChannelsPending,
  refetchWhilePending,
  scopedKey,
  teamsQuery,
} from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Findings,
  findTools,
  InstallationCapacity,
  InstallationLimits,
  MoreLink,
  OPERATIONS_MESSAGES,
  OperationsHead,
  type OperationsTab,
  QueueAgents,
  QueueFlow,
  QueueHistoryChart,
  SessionCounts,
  sortTools,
  TeamBudgets,
  TOOL_DETAIL_CALLS,
  type ToolCallSort,
  ToolDetail,
  type ToolSort,
  ToolsFilter,
  ToolsSummary,
  ToolTable,
  USAGE_BREAKDOWN_LIMIT,
  USAGE_SPLITS,
  USAGE_TAB_PERIODS,
  UsageBasis,
  UsageBreakdown,
  UsageCell,
  UsageCostTable,
  UsageCostTrend,
  UsageFilters,
  UsageGrid,
  UsageInitiatorSplit,
  UsageKpis,
  UsageOutcomes,
  type UsagePeriod,
  type UsagePickOption,
  UsageReadAt,
  type UsageSplit,
  UsageTokenMix,
  UsageToolCallsCard,
  UsageTotalsCard,
  UsageTrendCard,
  type UsageTrendKind,
  viewerSessionCounts,
} from "@werft-ai/react/components";
import {
  Badge,
  Card,
  EmptyState,
  linkVariants,
  Section,
  Skeleton,
} from "@werft-ai/ui";
import { useEffect, useId, useRef, useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { PrivateChannelsPending } from "../components/private-channels-pending.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { slotsOf, useInstallationLimits } from "./execution-now.tsx";
import {
  type OperationsSearch,
  type OperationsToolsSearch,
  type OperationsUsageSearch,
  operationsSearch,
} from "./operations-search.ts";
import { builtinToolNote } from "./operations-tool-notes.ts";
import { SESSION_FILTERS } from "./sessions.tsx";
import {
  narrowed,
  narrowKey,
  narrowQuery,
  type UsageBreakdownRows,
  type UsageNarrow,
  usagePeriod,
} from "./usage.tsx";
import { UsageAdminZeroed } from "./usage-admin-zeroed.tsx";

const USAGE_STALE_MS = 60_000;
const TOP_AGENTS = 3;
const USAGE_TRENDS: readonly UsageTrendKind[] = [
  "sessions",
  "runTime",
  "tokens",
];

function useUsageFilters() {
  // Every tab with filters validates its search as OperationsSearch at least.
  const search: OperationsSearch = useSearch({ strict: false });
  const navigate = useNavigate();
  const operator = useHasPermission("usage.installation_read");
  const scope: UsageSummaryScope = operator
    ? (search.scope ?? "installation")
    : "me";
  const days = search.days ?? 30;
  return {
    operator,
    scope,
    days,
    setScope: (next: UsageSummaryScope) =>
      void navigate({ to: ".", search: (prev) => ({ ...prev, scope: next }) }),
    setDays: (next: UsagePeriod) =>
      void navigate({ to: ".", search: (prev) => ({ ...prev, days: next }) }),
  };
}

/**
 * Day buckets of a period. A fixed `until` lets a screen read 90 days once
 * and cut the 7- and 30-day views from the same answer.
 */
function usageSeriesQuery(
  client: ApiClient,
  scope: UsageSummaryScope,
  since: string,
  until: string,
  /** Left out, the API reads days. */
  bucket?: UsageSeriesQuery["bucket"],
  narrow: UsageNarrow = {},
  /** Splits each bucket's cost into the period's top names and the rest. */
  by?: UsageBreakdownBy,
) {
  const key = narrowed(narrow)
    ? scopedKey(
        client,
        "usage-series",
        scope,
        since,
        until,
        bucket ?? null,
        ...narrowKey(narrow),
      )
    : bucket === undefined
      ? scopedKey(client, "usage-series", scope, since, until)
      : scopedKey(client, "usage-series", scope, since, until, bucket);
  return queryOptions({
    queryKey: by === undefined ? key : ([...key, "by", by] as const),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/series", {
          params: {
            query: {
              scope,
              since,
              until,
              ...(bucket === undefined ? {} : { bucket }),
              ...narrowQuery(narrow),
              ...(by === undefined
                ? {}
                : { by, top: USAGE_SERIES_TOP_DEFAULT }),
            },
          },
        }),
      ) as Promise<UsageSeriesResponse>,
    retry: false,
  });
}

function usageBreakdownQuery(
  client: ApiClient,
  scope: UsageSummaryScope,
  since: string,
  by: UsageBreakdownBy,
  until: string,
  narrow: UsageNarrow = {},
  rows: UsageBreakdownRows = {},
) {
  return queryOptions({
    queryKey: scopedKey(
      client,
      "usage-breakdown",
      scope,
      since,
      until,
      by,
      ...narrowKey(narrow),
      // One object, so a search never takes a narrow's place in the key.
      ...(rows.limit === undefined && rows.q === undefined
        ? []
        : [{ limit: rows.limit ?? null, q: rows.q ?? null }]),
    ),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/breakdown", {
          params: {
            query: {
              scope,
              since,
              by,
              until,
              ...narrowQuery(narrow),
              ...(rows.limit === undefined ? {} : { limit: rows.limit }),
              ...(rows.q === undefined ? {} : { q: rows.q }),
            },
          },
        }),
      ) as Promise<UsageBreakdownResponse>,
    retry: false,
  });
}

/** The period's session cost against the outcomes those sessions reached. */
function usageOutcomesQuery(
  client: ApiClient,
  scope: UsageSummaryScope,
  since: string,
  until: string,
  narrow: UsageNarrow = {},
) {
  return queryOptions({
    queryKey: scopedKey(
      client,
      "usage-outcomes",
      scope,
      since,
      until,
      ...narrowKey(narrow),
    ),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/outcomes", {
          params: { query: { scope, since, until, ...narrowQuery(narrow) } },
        }),
      ) as Promise<UsageOutcomesResponse>,
    retry: false,
  });
}

function usagePeopleQuery(
  client: ApiClient,
  since: string,
  until: string,
  agentId: string | null = null,
  teamId: string | null = null,
) {
  return queryOptions({
    queryKey:
      teamId === null
        ? scopedKey(client, "usage-people", since, until, agentId)
        : scopedKey(client, "usage-people", since, until, agentId, teamId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/people", {
          params: {
            query: {
              since,
              until,
              ...(agentId === null ? {} : { agent_id: agentId }),
              ...(teamId === null ? {} : { team_id: teamId }),
            },
          },
        }),
      ) as Promise<UsagePeopleResponse>,
    retry: false,
  });
}

/** The agents a breakdown by agent lists, for an agent pick. */
function agentOptions(
  breakdown: UsageBreakdownResponse | undefined,
): readonly UsagePickOption[] | undefined {
  return breakdown?.rows.flatMap((row) =>
    row.key === null ? [] : [{ id: row.key, label: row.label ?? row.key }],
  );
}

/**
 * The usage tab's team and agent picks, as the address holds them. The
 * agents offered are the period's agents of the team picked; a team is
 * picked only by a viewer who may list the workspace's teams.
 */
function useUsageNarrow(
  scope: UsageSummaryScope,
  since: string,
  until: string,
) {
  const { client } = useWerft();
  const navigate = useNavigate();
  const search = useSearch({ from: "/authed/operations/usage" });
  const listsTeams = useHasPermission("team.manage");
  const teamId = listsTeams ? search.team_id : undefined;
  const agentId = search.agent_id;
  const agents = useQuery({
    ...usageBreakdownQuery(
      client,
      scope,
      since,
      "agent",
      until,
      teamId === undefined ? {} : { team_id: teamId },
    ),
    placeholderData: keepPreviousData,
    staleTime: USAGE_STALE_MS,
  });
  const teams = useQuery({ ...teamsQuery(client), enabled: listsTeams });
  const go = (next: UsageNarrow, replace = false) =>
    void navigate({
      to: ".",
      search: (prev: OperationsUsageSearch) => ({ ...prev, ...next }),
      replace,
    });
  // The team the reader just picked, until its own agents answer: an agent
  // outside it then goes. An address opened as it is keeps both.
  const [pickedTeam, setPickedTeam] = useState<string>();
  const teamAgents = agents.isPlaceholderData ? undefined : agents.data;
  const settling = pickedTeam !== undefined && pickedTeam === teamId;
  useEffect(() => {
    if (!settling || (teamAgents === undefined && !agents.isError)) return;
    setPickedTeam(undefined);
    // Without the list there is nothing to check the agent against: it stays.
    if (teamAgents && !teamAgents.rows.some((row) => row.key === agentId))
      go({ agent_id: undefined }, true);
  });
  return {
    narrow: {
      ...(teamId === undefined ? {} : { team_id: teamId }),
      ...(agentId === undefined ? {} : { agent_id: agentId }),
    } satisfies UsageNarrow,
    /** The agent may yet go: the figures for the pair are not shown. */
    settling,
    team: listsTeams
      ? {
          value: teamId,
          options: teams.data?.items.map((team) => ({
            id: team.id,
            label: team.name,
          })),
          onChange: (next: string | undefined) => {
            setPickedTeam(agentId === undefined ? undefined : next);
            go({ team_id: next });
          },
        }
      : undefined,
    agent: {
      value: agentId,
      // While the list loads, the previous one names the pick and offers
      // nothing else: those agents may not be the team's.
      options:
        agentOptions(teamAgents) ??
        agentOptions(agents.data)?.filter((option) => option.id === agentId),
      onChange: (next: string | undefined) => {
        setPickedTeam(undefined);
        go({ agent_id: next });
      },
    },
    onClear: () => {
      setPickedTeam(undefined);
      go({ team_id: undefined, agent_id: undefined });
    },
  };
}

function usageToolsQuery(
  client: ApiClient,
  scope: UsageSummaryScope,
  since: string,
  until: string,
  agentId: string | undefined,
) {
  return queryOptions({
    queryKey: scopedKey(
      client,
      "usage-tools",
      scope,
      since,
      until,
      agentId ?? null,
    ),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/tools", {
          params: {
            query: {
              scope,
              since,
              until,
              ...(agentId ? { agent_id: agentId } : {}),
            },
          },
        }),
      ) as Promise<UsageToolsResponse>,
    retry: false,
  });
}

function usageToolCallsQuery(
  client: ApiClient,
  name: string,
  scope: UsageSummaryScope,
  since: string,
  until: string,
  agentId: string | undefined,
  sort: ToolCallSort,
) {
  return queryOptions({
    queryKey: scopedKey(
      client,
      "usage-tool-calls",
      name,
      scope,
      since,
      until,
      agentId ?? null,
      sort,
    ),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/tools/{name}/calls", {
          params: {
            path: { name },
            query: {
              scope,
              since,
              until,
              sort,
              limit: TOOL_DETAIL_CALLS,
              ...(agentId ? { agent_id: agentId } : {}),
            },
          },
        }),
      ) as Promise<UsageToolCallsResponse>,
    refetchInterval: refetchWhilePending(),
    retry: false,
  });
}

/**
 * The execution queue over the last hour, for the installation's readers.
 * An api from before it answers 404: the section is left out.
 */
function ExecutionQueue() {
  const { client } = useWerft();
  const flow = useQuery({
    queryKey: scopedKey(client, "execution-queue"),
    queryFn: () => unwrap(client.GET("/v1/execution-queue")),
    refetchInterval: refetchWhilePending(60_000),
    retry: false,
  });
  if (flow.isError && isApiError(flow.error, "NOT_FOUND")) return null;
  return (
    <>
      <QueueFlow
        flow={flow.data}
        error={
          flow.isError ? (
            <Card className="py-0">
              <LoadFailure
                error={flow.error}
                onRetry={() => void flow.refetch()}
              />
            </Card>
          ) : undefined
        }
      />
      {/* An api from before the samples answers without them: no chart. */}
      {flow.isError || (flow.data && !flow.data.history) ? null : (
        <QueueHistoryChart history={flow.data?.history} />
      )}
      {flow.isError || (flow.data && !flow.data.agents) ? null : (
        <QueueAgents agents={flow.data?.agents} />
      )}
    </>
  );
}

const TAB_PATHS: Readonly<Record<OperationsTab, string>> = {
  overview: "/operations",
  usage: "/operations/usage",
  tools: "/operations/tools",
  limits: "/operations/limits",
};

const TABS: readonly OperationsTab[] = ["overview", "usage", "tools", "limits"];

function useCurrentTab() {
  const pathname = useRouterState({
    // The screen on show, not the one still loading: the head moves with it.
    select: (s) => (s.resolvedLocation ?? s.location).pathname,
  });
  const tabs = TABS;
  const current =
    tabs.find(
      (tab) =>
        tab !== "overview" && pathname.replace(/\/$/, "") === TAB_PATHS[tab],
    ) ?? "overview";
  return { tabs, current };
}

function periodFiltersFor(
  tab: OperationsTab,
  search: Record<string, unknown>,
): OperationsSearch {
  return tab === "limits" ? {} : operationsSearch(search);
}

function MenuHead() {
  const { tabs, current } = useCurrentTab();
  return (
    <OperationsHead
      tabs={tabs}
      current={current}
      tabLink={(tab, label) => (
        <Link
          to={TAB_PATHS[tab]}
          search={(prev) => periodFiltersFor(tab, prev)}
          activeOptions={{ exact: true, includeSearch: false }}
        >
          {label}
        </Link>
      )}
    />
  );
}

export function OperationsLayout() {
  return (
    <>
      <MenuHead />
      <Outlet />
    </>
  );
}

export function OperationsOverviewScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const filters = useUsageFilters();
  const { since, until } = usagePeriod(filters.days);
  const counts = useQuery({
    queryKey: scopedKey(client, "session-counts"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions/counts"),
      ) as Promise<CountSessionsResponse>,
    refetchInterval: refetchWhilePending(30_000),
    retry: false,
  });
  const limits = useInstallationLimits(filters.operator);
  const installationCounts = filters.operator
    ? limits.data?.usage.sessions
    : undefined;
  // The KPIs add up the series: the summary is slow over a long period.
  const series = useQuery({
    ...usageSeriesQuery(client, filters.scope, since, until),
    placeholderData: keepPreviousData,
    staleTime: USAGE_STALE_MS,
  });
  const tools = useQuery({
    ...usageToolsQuery(client, filters.scope, since, until, undefined),
    placeholderData: keepPreviousData,
    staleTime: USAGE_STALE_MS,
  });
  const agents = useQuery({
    ...usageBreakdownQuery(client, filters.scope, since, "agent", until),
    placeholderData: keepPreviousData,
    staleTime: USAGE_STALE_MS,
  });
  return (
    <div
      aria-busy={
        series.isPending || tools.isPending || agents.isPending || undefined
      }
      className="flex min-w-0 flex-col gap-8"
    >
      <PrivateChannelsPending pending={privateChannelsPending(counts.data)} />
      <SessionCounts
        // The whole installation's for its operator; a server older than
        // those figures, or anyone else, gets the ones they can see.
        installation={installationCounts !== undefined}
        counts={
          installationCounts ??
          (filters.operator && !limits.isError && !limits.data
            ? undefined
            : counts.data && viewerSessionCounts(counts.data.counts))
        }
        slots={
          !filters.operator || limits.isError
            ? undefined
            : limits.data
              ? slotsOf(limits.data)
              : null
        }
        statusLink={(status, link) => {
          const filter = SESSION_FILTERS.find((name) => name === status);
          return (
            <Link
              to="/sessions"
              search={filter ? { status: filter } : {}}
              className={link.className}
            >
              {link.children}
            </Link>
          );
        }}
        error={
          counts.isError ? (
            <Card className="py-0">
              <LoadFailure
                error={counts.error}
                onRetry={() => void counts.refetch()}
              />
            </Card>
          ) : undefined
        }
      />
      {filters.operator ? <ExecutionQueue /> : null}
      {filters.operator ? (
        <InstallationCapacity
          limits={limits.data}
          error={
            limits.isError ? (
              <Card className="py-0">
                <LoadFailure
                  error={limits.error}
                  onRetry={() => void limits.refetch()}
                />
              </Card>
            ) : undefined
          }
        />
      ) : null}
      <div>
        <UsageFilters
          {...(filters.operator
            ? { scope: filters.scope, onScopeChange: filters.setScope }
            : {})}
          days={filters.days}
          onDaysChange={filters.setDays}
        />
        <Section
          title={t("operations.recent", { days: filters.days })}
          actions={
            <MoreLink asChild>
              <Link to="/operations/usage" search={(prev) => prev}>
                {t("operations.usageMore")}
              </Link>
            </MoreLink>
          }
        >
          {series.isError ? (
            <Card className="py-0">
              <LoadFailure
                error={series.error}
                onRetry={() => void series.refetch()}
              />
            </Card>
          ) : (
            <UsageKpis
              buckets={series.data?.buckets}
              unknownPrice={series.data?.unknown_price}
            />
          )}
        </Section>
      </div>
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        <Section
          title={t("operations.findings")}
          description={t("operations.findings.description")}
          actions={
            <MoreLink asChild>
              <Link to="/operations/tools" search={(prev) => prev}>
                {t("operations.findings.more")}
              </Link>
            </MoreLink>
          }
        >
          {tools.isError ? (
            <Card className="py-0">
              <LoadFailure
                error={tools.error}
                onRetry={() => void tools.refetch()}
              />
            </Card>
          ) : (
            <Findings data={tools.data} />
          )}
        </Section>
        <Section
          title={t("operations.topAgents")}
          description={t("operations.topAgentsNote", { days: filters.days })}
        >
          {agents.isError ? (
            <Card className="py-0">
              <LoadFailure
                error={agents.error}
                onRetry={() => void agents.refetch()}
              />
            </Card>
          ) : (
            <UsageCostTable
              label={t("operations.topAgents")}
              head={t("operations.agent")}
              by="agent"
              rows={agents.data?.rows.slice(0, TOP_AGENTS)}
              tokens={false}
              conversation
              placeholderRows={TOP_AGENTS}
            />
          )}
        </Section>
      </div>
    </div>
  );
}

type Answer<T> = { readonly data: T | undefined; readonly error: Error | null };

type UsageSet = {
  readonly key: string;
  readonly scope: UsageSummaryScope;
  readonly series: Answer<UsageSeriesResponse>;
  /** The same buckets split by the split's top names. */
  readonly cost: Answer<UsageSeriesResponse>;
  readonly split: UsageSplit;
  readonly days: UsagePeriod;
  readonly names: Answer<UsageBreakdownResponse>;
  readonly models: Answer<UsageBreakdownResponse>;
  readonly agents: Answer<UsageBreakdownResponse>;
  /** With the split, the search and the unfolding it was read for. */
  readonly splits: Answer<UsageBreakdownResponse> & {
    readonly by: UsageSplit;
    readonly find: string | undefined;
    readonly all: boolean;
  };
  readonly outcomes: Answer<UsageOutcomesResponse>;
  /** Absent when the reader may not see each person's share. */
  readonly people: Answer<UsagePeopleResponse> | undefined;
};

export function OperationsUsageScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const filters = useUsageFilters();
  const period = usagePeriod(filters.days);
  const { since, until } = period;
  const picks = useUsageNarrow(filters.scope, since, until);
  const { narrow } = picks;
  // The split the address holds; the filters' own default without one. The
  // router keeps the raw value of a key the validator left out, so it is
  // checked here again.
  const { by } = useSearch({ from: "/authed/operations/usage" });
  const split: UsageSplit = USAGE_SPLITS.find((name) => name === by) ?? "agent";
  // Every card takes the buckets the API picks for the period: hours over
  // 24 hours, weeks over 90 days.
  const series = useQuery({
    ...usageSeriesQuery(client, filters.scope, since, until, "auto", narrow),
    placeholderData: keepPreviousData,
    staleTime: USAGE_STALE_MS,
  });
  const cost = useQuery({
    ...usageSeriesQuery(
      client,
      filters.scope,
      since,
      until,
      "auto",
      narrow,
      split,
    ),
    placeholderData: keepPreviousData,
    staleTime: USAGE_STALE_MS,
  });
  const breakdown = (by: UsageBreakdownBy) => ({
    ...usageBreakdownQuery(client, filters.scope, since, by, until, narrow),
    placeholderData: keepPreviousData,
    staleTime: USAGE_STALE_MS,
  });
  const models = useQuery(breakdown("model"));
  const agents = useQuery(breakdown("agent"));
  // The breakdown card's own read: the first rows unless every row or a name
  // is asked for.
  const [find, setFind] = useState<string>();
  const [all, setAll] = useState(false);
  const splits = useQuery({
    ...usageBreakdownQuery(
      client,
      filters.scope,
      since,
      split,
      until,
      narrow,
      find !== undefined
        ? { q: find }
        : all
          ? {}
          : { limit: USAGE_BREAKDOWN_LIMIT },
    ),
    placeholderData: keepPreviousData,
    staleTime: USAGE_STALE_MS,
  });
  const navigate = useNavigate();
  const setSplit = (next: UsageSplit) => {
    setFind(undefined);
    setAll(false);
    void navigate({
      to: ".",
      search: (prev: OperationsUsageSearch) => ({ ...prev, by: next }),
    });
  };
  // The split's every name, for how many the cost trend's rest holds; by
  // agent or model the same answer as above.
  const names = useQuery(breakdown(split));
  const outcomes = useQuery({
    ...usageOutcomesQuery(client, filters.scope, since, until, narrow),
    placeholderData: keepPreviousData,
    staleTime: USAGE_STALE_MS,
  });
  // Each person's share of the person part: the workspace's readers, on the
  // installation scope its figures are.
  const seesPeople =
    useHasPermission("usage.people_read") && filters.scope === "installation";
  const people = useQuery({
    ...usagePeopleQuery(
      client,
      since,
      until,
      narrow.agent_id ?? null,
      narrow.team_id ?? null,
    ),
    enabled: seesPeople,
    placeholderData: keepPreviousData,
    staleTime: USAGE_STALE_MS,
  });
  // The answers are shown as one set (figures, failures and the basis
  // line together). A set is taken once every query has answered for the
  // picked scope and period and none is fetching, or at once when the picked
  // period is already cached; otherwise the set on screen stays.
  const queries = seesPeople
    ? [series, cost, names, models, agents, splits, outcomes, people]
    : [series, cost, names, models, agents, splits, outcomes];
  const key = `${filters.scope} ${since} ${until} ${narrow.team_id} ${narrow.agent_id} ${split}`;
  const answered =
    !picks.settling &&
    queries.every(
      (query) => !query.isPlaceholderData && (query.isSuccess || query.isError),
    );
  const fetching = picks.settling || queries.some((query) => query.isFetching);
  const set = useRef<UsageSet | undefined>(undefined);
  if (answered && (!fetching || set.current?.key !== key))
    set.current = {
      key,
      scope: filters.scope,
      series: { data: series.data, error: series.error },
      cost: { data: cost.data, error: cost.error },
      split,
      days: filters.days,
      names: { data: names.data, error: names.error },
      models: { data: models.data, error: models.error },
      agents: { data: agents.data, error: agents.error },
      splits: {
        data: splits.data,
        error: splits.error,
        by: split,
        find,
        all,
      },
      outcomes: { data: outcomes.data, error: outcomes.error },
      people: seesPeople
        ? { data: people.data, error: people.error }
        : undefined,
    };
  const shown = set.current;
  // A conversation call may settle at no cost, so the agents' call count
  // says whether the period had one; the series alone cannot.
  // Without the agents' answer, or when their refetch failed over an older
  // one, the period is not called empty: the failure and its retry stay.
  const agentTotals = shown?.agents.error
    ? undefined
    : shown?.agents.data?.totals;
  const talked = (agentTotals?.conversation?.call_count ?? 0) > 0;
  const empty =
    agentTotals !== undefined &&
    !talked &&
    (shown?.series.data?.buckets.every(
      (bucket) =>
        bucket.session_count === 0 &&
        Number(bucket.conversation_cost_usd) === 0 &&
        bucket.conversation_cost_complete,
    ) ??
      false);
  const failure = (error: Error, retry: () => unknown) => (
    <Card className="py-0">
      <LoadFailure error={error} onRetry={() => void retry()} />
    </Card>
  );
  const totals = (
    <UsageTotalsCard
      buckets={shown?.series.data?.buckets}
      unknownPrice={shown?.series.data?.unknown_price}
      mix={shown?.models.error ? null : shown?.models.data?.totals}
    />
  );
  return (
    <>
      <UsageFilters
        {...(filters.operator
          ? { scope: filters.scope, onScopeChange: filters.setScope }
          : {})}
        days={filters.days}
        onDaysChange={filters.setDays}
        periods={USAGE_TAB_PERIODS}
        team={picks.team}
        agent={picks.agent}
        onClear={picks.onClear}
        split={split}
        onSplitChange={setSplit}
        basis={
          shown?.series.error || empty ? undefined : (
            <UsageReadAt
              refreshedAt={shown?.series.data?.refreshed_at}
              className="leading-4"
            />
          )
        }
      />
      {shown?.series.error ? (
        <div aria-busy={fetching || undefined}>
          {/* An API that refuses bucket=auto refused both. */}
          {failure(shown.series.error, () =>
            Promise.all([series.refetch(), cost.refetch()]),
          )}
        </div>
      ) : empty ? (
        <div
          aria-busy={fetching || undefined}
          className="flex min-w-0 flex-col gap-8"
        >
          <UsageGrid>
            <UsageCell span={12}>{totals}</UsageCell>
          </UsageGrid>
          <EmptyState title={t("operations.usageEmpty")} />
        </div>
      ) : (
        <div
          aria-busy={fetching || undefined}
          className="flex min-w-0 flex-col gap-4"
        >
          <UsageGrid>
            <UsageCell span={8}>
              <UsageCostTrend
                series={shown?.cost.data}
                split={shown?.split ?? split}
                restCount={
                  shown?.names.error || !shown?.names.data
                    ? undefined
                    : shown.names.data.rows.length -
                      (shown.cost.data?.top?.length ?? 0)
                }
                days={shown?.days ?? filters.days}
                error={
                  shown?.cost.error ? (
                    <LoadFailure
                      error={shown.cost.error}
                      onRetry={() => void cost.refetch()}
                    />
                  ) : undefined
                }
              />
            </UsageCell>
            <UsageCell span={4}>{totals}</UsageCell>
            {USAGE_TRENDS.map((kind) => (
              <UsageCell key={kind} span={4}>
                <UsageTrendCard
                  kind={kind}
                  buckets={shown?.series.data?.buckets}
                  unit={shown?.series.data?.bucket}
                />
              </UsageCell>
            ))}
            <UsageCell span={7}>
              <UsageBreakdown
                // A new split starts with an empty search box.
                key={shown?.splits.by ?? split}
                by={shown?.splits.by ?? split}
                answer={shown?.splits.error ? undefined : shown?.splits.data}
                error={
                  shown?.splits.error ? (
                    <LoadFailure
                      error={shown.splits.error}
                      onRetry={() => void splits.refetch()}
                    />
                  ) : undefined
                }
                find={shown?.splits.find}
                // The old split's card stays until the new one is read; what
                // was typed there is not the new split's search.
                onFind={(q) => {
                  if ((shown?.splits.by ?? split) === split) setFind(q);
                }}
                all={shown?.splits.all ?? false}
                onShowAll={() => setAll(true)}
                judgmentLink={(agentId, children) => (
                  <Link
                    to="/agents/$id"
                    params={{ id: agentId }}
                    search={{ tab: "slack" }}
                    hash="slack-judgments"
                    className={linkVariants()}
                  >
                    {children}
                  </Link>
                )}
              />
            </UsageCell>
            <UsageCell span={5}>
              {/* The models' read fills the token mix: its failure, and the
                  retry, take the card's place. */}
              {shown?.models.error ? (
                failure(shown.models.error, models.refetch)
              ) : (
                <UsageTokenMix totals={shown?.models.data?.totals} />
              )}
            </UsageCell>
            <UsageCell span={6}>
              {shown?.agents.error ? null : (
                <div className="flex min-w-0 flex-col gap-3">
                  <UsageInitiatorSplit
                    totals={agentTotals}
                    people={shown?.people?.data?.people}
                    sessionsLink={(children) => (
                      <Link to="/sessions" className={linkVariants()}>
                        {children}
                      </Link>
                    )}
                  />
                  {shown?.people?.error
                    ? failure(shown.people.error, people.refetch)
                    : null}
                </div>
              )}
            </UsageCell>
            <UsageCell span={6}>
              <UsageOutcomes
                data={shown?.outcomes.error ? undefined : shown?.outcomes.data}
                error={
                  shown?.outcomes.error ? (
                    <LoadFailure
                      error={shown.outcomes.error}
                      onRetry={() => void outcomes.refetch()}
                    />
                  ) : undefined
                }
              />
            </UsageCell>
            <UsageCell span={12}>
              <UsageAdminZeroed
                scope={filters.scope}
                since={since}
                until={until}
                narrow={narrow}
              />
            </UsageCell>
          </UsageGrid>
          <UsageBasis
            scope={shown?.scope ?? filters.scope}
            period={shown?.series.data?.period ?? period}
          />
        </div>
      )}
    </>
  );
}

export function OperationsToolsScreen() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const filters = useUsageFilters();
  const { agent_id: agentId } = useSearch({ from: "/authed/operations/tools" });
  const navigate = useNavigate();
  const { since, until } = usagePeriod(filters.days);
  const tools = useQuery({
    ...usageToolsQuery(client, filters.scope, since, until, agentId),
    placeholderData: keepPreviousData,
    staleTime: USAGE_STALE_MS,
  });
  // The tab's one filter, over its table: no team and no split here.
  const agents = useQuery({
    ...usageBreakdownQuery(client, filters.scope, since, "agent", until),
    placeholderData: keepPreviousData,
    staleTime: USAGE_STALE_MS,
  });
  const [sort, setSort] = useState<ToolSort>("calls");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string>();
  const [callSort, setCallSort] = useState<ToolCallSort>("recent");
  const detailId = useId();
  const rows = tools.data?.tools;
  // A pick that left this period's list stays: its calls answer for it.
  const tool =
    picked === undefined ? rows?.[0] : rows?.find((row) => row.name === picked);
  const name = rows && (picked ?? tool?.name);
  // Another period's list cannot say the pick is missing from this one.
  const unlisted =
    name !== undefined && tool === undefined && !tools.isPlaceholderData;
  const callsQuery = usageToolCallsQuery(
    client,
    name ?? "",
    filters.scope,
    since,
    until,
    agentId,
    callSort,
  );
  const calls = useQuery({
    ...callsQuery,
    // Asked once the period's own list came and holds a tool.
    enabled:
      name !== undefined && !tools.isPlaceholderData && rows?.length !== 0,
    // Only a sort change keeps the old answer: it is the same tool and days.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey.slice(0, -1).join("\n") ===
      callsQuery.queryKey.slice(0, -1).join("\n")
        ? previous
        : undefined,
    staleTime: USAGE_STALE_MS,
  });
  // Said only once this period's calls answered with none: a tool cut off a
  // long list was still called.
  const quiet =
    unlisted &&
    calls.data !== undefined &&
    calls.data.per_day.every((day) => day.calls === 0);
  const shown = rows && findTools(sortTools(rows, sort), query);
  const detail =
    tools.isError || rows?.length === 0 ? undefined : (
      <ToolDetail
        id={detailId}
        // Said only for the reader's own pick, not the first row shown by
        // default; the words stay while the pick leaves the list and returns.
        announce={picked !== undefined}
        listed={!unlisted}
        quietPeriod={
          quiet
            ? OPERATIONS_MESSAGES[locale].usageFilters.days(filters.days)
            : undefined
        }
        name={name}
        tool={tool}
        perDay={calls.data?.per_day}
        calls={calls.data?.calls}
        callSort={callSort}
        onCallSortChange={setCallSort}
        error={
          calls.isError ? (
            <LoadFailure
              error={calls.error}
              onRetry={() => void calls.refetch()}
            />
          ) : undefined
        }
      />
    );
  return (
    <>
      <UsageFilters
        {...(filters.operator
          ? { scope: filters.scope, onScopeChange: filters.setScope }
          : {})}
        days={filters.days}
        onDaysChange={filters.setDays}
      />
      <div
        aria-busy={tools.isPending || undefined}
        className="@container flex min-w-0 flex-col gap-8"
      >
        {tools.isError ? null : rows?.length === 0 ? null : tools.data &&
          tools.data.per_day === undefined ? (
          // An API from before per_day: its sentence over the listed tools.
          <ToolsSummary
            tools={rows}
            period={t("operations.recent", { days: filters.days })}
          />
        ) : (
          <UsageToolCallsCard perDay={tools.data?.per_day} />
        )}
        <PrivateChannelsPending pending={privateChannelsPending(calls.data)} />
        {/* No gap of its own: the picked tool keeps its space from the
            table, and its heading sticks over the table in this box. */}
        <div className="flex min-w-0 flex-col">
          <Section
            title={t("operations.tools")}
            badge={
              <Badge>
                {rows ? (
                  rows.length
                ) : (
                  <Skeleton
                    inline
                    decorative
                    width="0.75rem"
                    height="1lh"
                    className="justify-center"
                  />
                )}
              </Badge>
            }
          >
            <ToolsFilter
              sort={sort}
              onSortChange={setSort}
              onQueryChange={setQuery}
              agent={{
                value: agentId,
                options: agentOptions(agents.data),
                onChange: (next) =>
                  void navigate({
                    to: ".",
                    search: (prev: OperationsToolsSearch) => ({
                      ...prev,
                      agent_id: next,
                    }),
                  }),
              }}
            />
            {tools.isError ? (
              <Card className="py-0">
                <LoadFailure
                  error={tools.error}
                  onRetry={() => void tools.refetch()}
                />
              </Card>
            ) : (
              <ToolTable
                tools={shown}
                label={t("operations.tools")}
                selected={tool?.name}
                onSelect={setPicked}
                controls={detail ? detailId : undefined}
                describe={(name) =>
                  rows?.find((row) => row.name === name)?.description ??
                  builtinToolNote(locale, name)
                }
                searched={query !== ""}
              />
            )}
          </Section>
          {detail}
        </div>
      </div>
    </>
  );
}

// The API's largest page, so a few calls read every team.
const TEAM_BUDGETS_PAGE = 100;

/**
 * Every team's budget, page after page, for those who manage teams. An api
 * from before the list answers 404 and a refused read 403: the section is
 * left out, as for one who may not read it.
 */
function TeamBudgetsSection() {
  const { client } = useWerft();
  const budgets = useQuery({
    queryKey: scopedKey(client, "team-budgets"),
    queryFn: async () => {
      const items: ListTeamBudgetsResponse["items"][number][] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        // A cursor handed back twice would page forever.
        if (cursor !== undefined) {
          if (seen.has(cursor))
            throw new Error("GET /v1/team-budgets repeated a cursor");
          seen.add(cursor);
        }
        const page = (await unwrap(
          client.GET("/v1/team-budgets", {
            params: {
              query: {
                limit: TEAM_BUDGETS_PAGE,
                ...(cursor ? { cursor } : {}),
              },
            },
          }),
        )) as ListTeamBudgetsResponse;
        items.push(...page.items);
        cursor = page.next_cursor ?? undefined;
      } while (cursor);
      return items;
    },
    retry: false,
  });
  if (
    budgets.isError &&
    (isApiError(budgets.error, "NOT_FOUND") ||
      isApiError(budgets.error, "FORBIDDEN"))
  )
    return null;
  return (
    <TeamBudgets
      budgets={budgets.data}
      teamLink={(teamId, name) => (
        <Link
          to="/members/teams/$teamId"
          params={{ teamId }}
          className={linkVariants()}
        >
          {name}
        </Link>
      )}
      error={
        budgets.isError ? (
          <Card className="py-0">
            <LoadFailure
              error={budgets.error}
              onRetry={() => void budgets.refetch()}
            />
          </Card>
        ) : undefined
      }
    />
  );
}

export function OperationsLimitsScreen() {
  const { client } = useWerft();
  const managesTeams = useHasPermission("team.manage");
  const operator = useHasPermission("usage.installation_read");
  const installation = useInstallationLimits(operator);
  const own = useQuery({
    queryKey: scopedKey(client, "limits", "me"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/limits", { params: { query: { scope: "me" } } }),
      ) as Promise<MemberLimitsResponse>,
    enabled: !operator,
    retry: false,
  });
  const limits = operator ? installation : own;
  return (
    <div className="flex min-w-0 flex-col gap-8">
      {managesTeams ? <TeamBudgetsSection /> : null}
      <InstallationLimits
        scope={operator ? "installation" : "me"}
        limits={limits.data}
        error={
          limits.isError ? (
            <Card className="py-0">
              <LoadFailure
                error={limits.error}
                onRetry={() => void limits.refetch()}
              />
            </Card>
          ) : undefined
        }
      />
    </div>
  );
}
