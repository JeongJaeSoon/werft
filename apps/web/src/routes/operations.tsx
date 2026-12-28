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
import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  UsageBreakdownBy,
  UsageBreakdownResponse,
  UsagePeopleResponse,
  UsageSeriesQuery,
  UsageSeriesResponse,
  UsageSummaryScope,
  UsageToolCallsResponse,
  UsageToolsResponse,
} from "@werft-ai/contracts";
import { readOnceMore, scopedKey, teamsQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  CostliestSessionsList,
  Findings,
  findTools,
  OPERATIONS_MESSAGES,
  OperationsHead,
  type OperationsTab,
  sortTools,
  TOOL_DETAIL_CALLS,
  type ToolCallPick,
  type ToolCallSort,
  ToolDetail,
  type ToolSort,
  ToolsFilter,
  ToolsSummary,
  ToolTable,
  USAGE_BREAKDOWN_LIMIT,
  USAGE_COST_TREND_MESSAGES,
  USAGE_DETAIL_KINDS,
  USAGE_SPLITS,
  USAGE_TAB_PERIODS,
  UsageBasis,
  UsageBreakdown,
  UsageCell,
  UsageCostTrend,
  UsageDetails,
  UsageFigures,
  UsageFilters,
  UsageGrid,
  UsageInitiatorSplit,
  type UsagePeriod,
  type UsagePickOption,
  UsageReadAt,
  type UsageSplit,
  UsageToolCallsCard,
} from "@werft-ai/react/components";
import {
  APP_NAV_BESIDE,
  Card,
  EmptyState,
  linkVariants,
  PHONE_QUERY,
  Sheet,
  SheetContent,
  useMediaQuery,
} from "@werft-ai/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { UsageClock, UsageClockProvider } from "../components/usage-clock.tsx";
import { useOpened } from "../components/window-steps.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { INSTALLATION_READ } from "./execution-now.tsx";
import { searchOfCost } from "./model-calls-search.ts";
import {
  type OperationsSearch,
  type OperationsToolsSearch,
  type OperationsUsageSearch,
  operationsSearch,
} from "./operations-search.ts";
import { builtinToolNote } from "./operations-tool-notes.ts";
import {
  narrowed,
  narrowKey,
  narrowQuery,
  type UsageBreakdownRows,
  type UsageNarrow,
  usagePeriod,
} from "./usage.tsx";
import {
  CostliestSessions,
  CostReview,
  OwnSessionLimits,
  SeatTime,
  USAGE_STALE_MS,
} from "./usage-cost-cards.tsx";

/** A hue for each of the five largest names; the rest share the grey one. */
const TOP_NAMES = 5;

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
              ...(by === undefined ? {} : { by, top: TOP_NAMES }),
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
  pick: ToolCallPick,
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
      pick,
      sort,
    ),
    queryFn: async () => {
      const page = (await unwrap(
        client.GET("/v1/usage/tools/{name}/calls", {
          params: {
            path: { name },
            query: {
              scope,
              since,
              until,
              sort,
              limit: TOOL_DETAIL_CALLS,
              ...(pick === "failed" ? { outcome: "failed" as const } : {}),
              ...(agentId ? { agent_id: agentId } : {}),
            },
          },
        }),
      )) as UsageToolCallsResponse;
      // An older server lists nameless rows for the sessions it hides.
      return {
        ...page,
        calls: page.calls.filter((call) => call.session_id !== null),
      };
    },
    refetchInterval: readOnceMore(),
    retry: false,
  });
}

const TAB_PATHS: Readonly<Record<OperationsTab, string>> = {
  usage: "/operations/usage",
  calls: "/operations/model-calls",
  now: "/operations",
  tools: "/operations/tools",
  limits: "/operations/limits",
};

const TABS: readonly OperationsTab[] = [
  "usage",
  "calls",
  "now",
  "tools",
  "limits",
];

function useCurrentTab() {
  const pathname = useRouterState({
    // The screen on show, not the one still loading: the head moves with it.
    select: (s) => (s.resolvedLocation ?? s.location).pathname,
  });
  const current =
    TABS.find((tab) => pathname.replace(/\/$/, "") === TAB_PATHS[tab]) ?? "now";
  // Budgets are the admins' to read.
  const admin = useHasPermission(INSTALLATION_READ);
  return {
    tabs: admin ? TABS : TABS.filter((tab) => tab !== "limits"),
    current,
  };
}

function periodFiltersFor(
  tab: OperationsTab,
  search: Record<string, unknown>,
): OperationsSearch {
  return tab === "limits" ? {} : operationsSearch(search);
}

function MenuHead({ aside }: { readonly aside: ReactNode }) {
  const { tabs, current } = useCurrentTab();
  return (
    <OperationsHead
      aside={aside}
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
  const [clock, setClock] = useState<HTMLElement | null>(null);
  // A phone's title is in the header, and the time beside it there.
  const phone = useMediaQuery(PHONE_QUERY, false);
  return (
    <UsageClockProvider value={clock}>
      <MenuHead
        aside={
          phone ? undefined : (
            <span ref={setClock} className="flex h-8 items-center" />
          )
        }
      />
      <Outlet />
    </UsageClockProvider>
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
  /** Absent when the reader may not see each person's share. */
  readonly people: Answer<UsagePeopleResponse> | undefined;
};

export function OperationsUsageScreen() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const phone = useMediaQuery(PHONE_QUERY, false);
  // "cost", "sessions" and "runTime", or the cost with the bar pressed in it:
  // "cost.2026-12-08".
  const details = useOpened("details", "open");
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
    ? [series, cost, names, models, agents, splits, people]
    : [series, cost, names, models, agents, splits];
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
    // A person's calls of unknown price leave every cost below at 0.
    !shown?.series.data?.unknown_price?.call_count &&
    (shown?.series.data?.buckets.every(
      (bucket) =>
        bucket.session_count === 0 &&
        // A team also spends in sessions made before it managed the agent.
        Number(bucket.cost_usd) === 0 &&
        bucket.cost_complete &&
        Number(bucket.conversation_cost_usd) === 0 &&
        bucket.conversation_cost_complete,
    ) ??
      false);
  const failure = (error: Error, retry: () => unknown) => (
    <Card className="py-0">
      <LoadFailure error={error} onRetry={() => void retry()} />
    </Card>
  );
  const restCount =
    shown?.names.error || !shown?.names.data
      ? undefined
      : shown.names.data.rows.length - (shown.cost.data?.top?.length ?? 0);
  const [opened, ...bar] = details.open ? (details.id ?? "").split(".") : [];
  const detail = USAGE_DETAIL_KINDS.find((kind) => kind === opened);
  const pickBar = (pick: string | undefined) =>
    details.show(pick === undefined ? "cost" : `cost.${pick}`);
  // The cost's parts come with the split, which may have failed alone.
  const detailSeries =
    detail === "cost" ? shown?.cost.data : shown?.series.data;
  const figures = (
    <UsageFigures
      buckets={shown?.series.data?.buckets}
      unknownPrice={shown?.series.data?.unknown_price}
      mix={shown?.models.error ? null : shown?.models.data?.totals}
      onDetails={empty ? undefined : details.show}
      callsLink={(children) => (
        <Link
          to="/operations/model-calls"
          search={searchOfCost(
            filters.scope,
            shown?.days ?? filters.days,
            narrow.agent_id,
          )}
        >
          {children}
        </Link>
      )}
    />
  );
  const trend = (
    <UsageCostTrend
      series={shown?.cost.data}
      split={shown?.split ?? split}
      restCount={restCount}
      days={shown?.days ?? filters.days}
      onDetails={shown?.cost.error ? undefined : () => details.show("cost")}
      onPick={pickBar}
      error={
        shown?.cost.error ? (
          <LoadFailure
            error={shown.cost.error}
            onRetry={() => void cost.refetch()}
          />
        ) : undefined
      }
    />
  );
  const ownLimits = (
    <UsageCell span={6}>
      <OwnSessionLimits />
    </UsageCell>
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
      />
      {shown?.series.error || empty ? null : (
        <UsageClock>
          <UsageReadAt refreshedAt={shown?.series.data?.refreshed_at} />
        </UsageClock>
      )}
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
          {figures}
          <EmptyState title={t("operations.usageEmpty")} />
          {/* Limits hold before a first session, and sessions from before
              the period may hold seats in it. */}
          <UsageGrid>
            {filters.scope === "me" ? (
              ownLimits
            ) : (
              <SeatTime since={since} until={until} narrow={narrow} />
            )}
          </UsageGrid>
        </div>
      ) : (
        <div
          aria-busy={fetching || undefined}
          className="flex min-w-0 flex-col gap-4"
        >
          {figures}
          {trend}
          <UsageGrid>
            {/* The models' read is of the cache hits alone: without it they
                are a dash above. */}
            {shown?.models.error ? (
              <UsageCell span={12}>
                {failure(shown.models.error, models.refetch)}
              </UsageCell>
            ) : null}
            <UsageCell span={12}>
              <CostliestSessions
                // Another scope is another list: the workspace's rows do not
                // stand under "mine" while that is read.
                key={filters.scope}
                scope={filters.scope}
                since={since}
                until={until}
                narrow={narrow}
              />
            </UsageCell>
            <UsageCell span={6}>
              {shown?.agents.error ? (
                failure(shown.agents.error, () =>
                  Promise.all([agents.refetch(), splits.refetch()]),
                )
              ) : (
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
            {filters.scope === "me" ? (
              ownLimits
            ) : (
              <>
                <UsageCell span={6}>
                  <CostReview since={since} until={until} narrow={narrow} />
                </UsageCell>
                <SeatTime since={since} until={until} narrow={narrow} />
              </>
            )}
          </UsageGrid>
          <UsageBasis
            scope={shown?.scope ?? filters.scope}
            period={shown?.series.data?.period ?? period}
          />
        </div>
      )}
      <Sheet
        open={detail !== undefined && detailSeries !== undefined}
        onOpenChange={details.setOpen}
      >
        {detail === undefined || detailSeries === undefined ? null : (
          <SheetContent
            side={phone ? "bottom" : "right"}
            phone="page"
            title={
              detail === "cost"
                ? USAGE_COST_TREND_MESSAGES[locale].title
                : OPERATIONS_MESSAGES[locale].usageTrend[detail]
            }
            closeLabel={t("common.close")}
            over
            className={phone ? undefined : "w-160 px-6"}
          >
            <UsageBasis
              scope={shown?.scope ?? filters.scope}
              period={detailSeries.period}
              rule={false}
            />
            <UsageDetails
              kind={detail}
              series={detailSeries}
              split={shown?.split ?? split}
              restCount={restCount}
              breakdown={shown?.names.error ? undefined : shown?.names.data}
              // An hour's key has a dot of its own.
              pick={bar.length > 0 ? bar.join(".") : undefined}
              onPick={pickBar}
              names={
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
                  // The old split's rows stay until the new ones are read; what
                  // was typed there is not the new split's search.
                  onFind={(q) => {
                    if ((shown?.splits.by ?? split) === split) setFind(q);
                  }}
                  all={shown?.splits.all ?? false}
                  onShowAll={() => setAll(true)}
                />
              }
              costliest={
                <CostliestSessions
                  key={filters.scope}
                  as={CostliestSessionsList}
                  scope={filters.scope}
                  since={since}
                  until={until}
                  narrow={narrow}
                />
              }
            />
          </SheetContent>
        )}
      </Sheet>
    </>
  );
}

export function OperationsToolsScreen() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const filters = useUsageFilters();
  const { agent_id: agentId, tool: picked } = useSearch({
    from: "/authed/operations/tools",
  });
  const navigate = useNavigate();
  const phone = useMediaQuery(PHONE_QUERY, false);
  const opened = useOpened("tool");
  const setPicked = (next: string | undefined) => {
    if (phone && next !== undefined) return opened.show(next);
    if (phone) return opened.setOpen(false);
    void navigate({
      to: ".",
      search: (prev: OperationsToolsSearch) => ({ ...prev, tool: next }),
      replace: true,
      resetScroll: false,
    });
  };
  const { since, until } = usagePeriod(filters.days);
  const tools = useQuery({
    ...usageToolsQuery(client, filters.scope, since, until, agentId),
    placeholderData: keepPreviousData,
    staleTime: USAGE_STALE_MS,
  });
  const agents = useQuery({
    ...usageBreakdownQuery(client, filters.scope, since, "agent", until),
    placeholderData: keepPreviousData,
    staleTime: USAGE_STALE_MS,
  });
  const [sort, setSort] = useState<ToolSort>("calls");
  const [query, setQuery] = useState("");
  // One a link opened is looked at for the call that led here, which may have
  // gone well.
  const [callPick, setCallPick] = useState<ToolCallPick>(
    picked === undefined ? "failed" : "all",
  );
  const [callSort, setCallSort] = useState<ToolCallSort>("recent");
  const beside = useMediaQuery(APP_NAV_BESIDE, true);
  // The answer before a filter changed keeps the cards and the panel in place,
  // their figures drawn as loading: they are not the picked period's.
  const loading = tools.isPending || tools.isPlaceholderData;
  const rows = tools.data?.tools;
  // A period or an agent without the picked tool closes its panel.
  const tool = rows?.find((row) => row.name === picked);
  const callsQuery = usageToolCallsQuery(
    client,
    tool?.name ?? "",
    filters.scope,
    since,
    until,
    agentId,
    callPick,
    callSort,
  );
  const calls = useQuery({
    ...callsQuery,
    // Asked once the period's own list came and holds the tool.
    enabled: tool !== undefined && !tools.isPlaceholderData,
    // The same tool and days keep their chart; which calls are listed, and
    // in what order, are the key's last two.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey.slice(0, -2).join("\n") ===
      callsQuery.queryKey.slice(0, -2).join("\n")
        ? previous
        : undefined,
    staleTime: USAGE_STALE_MS,
  });
  const describe = (name: string) =>
    rows?.find((row) => row.name === name)?.description ??
    builtinToolNote(locale, name);
  return (
    <>
      <UsageFilters
        {...(filters.operator
          ? { scope: filters.scope, onScopeChange: filters.setScope }
          : {})}
        days={filters.days}
        onDaysChange={filters.setDays}
        periods={USAGE_TAB_PERIODS}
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
      {/* An API from before the time answers without it. */}
      {tools.isError || (tools.data && !tools.data.refreshed_at) ? null : (
        <UsageClock>
          <UsageReadAt refreshedAt={tools.data?.refreshed_at} />
        </UsageClock>
      )}
      <div
        aria-busy={loading || undefined}
        className="@container flex min-w-0 flex-col gap-4"
      >
        {tools.isError || rows?.length === 0 ? null : (
          <Findings data={loading ? undefined : tools.data} />
        )}
        {tools.isError || rows?.length === 0 ? null : tools.data &&
          tools.data.per_day === undefined ? (
          // An API from before per_day: its sentence over the listed tools.
          <ToolsSummary
            tools={loading ? undefined : rows}
            period={t("operations.recent", { days: filters.days })}
          />
        ) : (
          <UsageToolCallsCard
            perDay={loading ? undefined : tools.data?.per_day}
            perHour={loading ? undefined : tools.data?.per_hour}
            refreshedAt={tools.data?.refreshed_at}
          />
        )}
        <ToolTable
          tools={
            loading || !rows
              ? undefined
              : findTools(sortTools(rows, sort), query)
          }
          sort={sort}
          onOpen={(name) => {
            setPicked(name);
            setCallPick("failed");
            setCallSort("recent");
          }}
          describe={describe}
          searched={query !== ""}
          filter={
            <ToolsFilter
              sort={sort}
              onSortChange={setSort}
              onQueryChange={setQuery}
            />
          }
          error={
            tools.isError ? (
              <LoadFailure
                error={tools.error}
                onRetry={() => void tools.refetch()}
              />
            ) : undefined
          }
        />
      </div>
      <Sheet
        // The page stays usable beside the panel; a phone's covers it.
        modal={!beside}
        open={tool !== undefined}
        onOpenChange={(open) => {
          if (!open) setPicked(undefined);
        }}
      >
        {tool === undefined ? null : (
          <SheetContent
            side={beside ? "right" : "bottom"}
            phone="page"
            title={tool.name}
            closeLabel={t("common.close")}
            className={beside ? "w-110" : undefined}
            // A drawer beside the page stays open on Escape by itself.
            onEscapeKeyDown={() => setPicked(undefined)}
          >
            <ToolDetail
              tool={tool}
              loading={loading}
              note={describe(tool.name)}
              perDay={calls.data?.per_day}
              perHour={calls.data?.per_hour}
              calls={calls.isPlaceholderData ? undefined : calls.data?.calls}
              callPick={callPick}
              onCallPickChange={setCallPick}
              callSort={callSort}
              onCallSortChange={setCallSort}
              modelCallLink={({ id, ...link }) => (
                <Link
                  to="/operations/model-calls"
                  search={{ scope: filters.scope, call: id }}
                  {...link}
                />
              )}
              error={
                calls.isError ? (
                  <LoadFailure
                    error={calls.error}
                    onRetry={() => void calls.refetch()}
                  />
                ) : undefined
              }
            />
          </SheetContent>
        )}
      </Sheet>
    </>
  );
}
