import {
  hashKey,
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  CountSessionsResponse,
  ListSessionsResponse,
  SessionRelation,
  SessionStatus,
} from "@werft-ai/contracts";
import {
  queryKeysOf,
  readOnceMore,
  waitingSessionsQuery,
} from "@werft-ai/core";
import { useSession, useWerft } from "@werft-ai/react";
import {
  type SessionActionProps,
  SessionDetail,
  type SessionDetailTab,
} from "@werft-ai/react/blocks";
import { piledCountText } from "@werft-ai/react/components";
import {
  Alert,
  AlertActions,
  AlertDescription,
  Button,
  EmptyState,
  type ItemCountTone,
  Page,
  SearchInput,
  Tabs,
  TabsList,
  TabsTrigger,
  Text,
} from "@werft-ai/ui";
import { Lock } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { agentsQuery } from "../api/queries.ts";
import { useHasPermission, useMe, useScopeReason } from "../auth/guard.tsx";
import {
  budgetZeroRefusal,
  useBudgetZeroOnSession,
} from "../components/budget-zero.tsx";
import { DockerGuide } from "../components/docker-guide.tsx";
import { hideRequestsQuery } from "../components/hidden-conversation.tsx";
import {
  CursorListFailure,
  type GoToPage,
  isPaged,
  ListPagination,
  pageParam,
  useCursorPage,
} from "../components/list-pages.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { NoApproverAdminsLink } from "../components/no-approver-admins-link.tsx";
import {
  HiddenSession,
  SessionHideRequest,
  SessionMenu,
} from "../components/own-conversation-hiding.tsx";
import { usePhoneHeaderSlot } from "../components/phone-header-slot.tsx";
import { reasonCode, reasonKey } from "../components/refusal.ts";
import { SEARCH_MAX, useSearchTerm } from "../components/search-term.ts";
import { SelectFilter } from "../components/select-filter.tsx";
import { useBackAfterLong } from "../components/session-seen.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider } from "../components/toast.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import { scheduleText } from "./agent-detail/routines.tsx";
import { AdminStopNotice } from "./session-admin-stop.tsx";
import {
  useAgentStopOnSession,
  useControlReason,
} from "./session-agent-stop.tsx";
import { SessionOutputsPanel } from "./session-outputs.tsx";
import { SessionsOverview } from "./session-overview.tsx";
import { SessionShareAction } from "./session-share-change.tsx";
import {
  SessionTaskClosed,
  SessionTaskNotice,
  SessionTaskRules,
} from "./session-task.tsx";
import { useSessionWatching } from "./session-watching.tsx";

export function loadError(error: unknown, onRetry: () => void) {
  if (isApiError(error, "FORBIDDEN")) {
    return <StatusScreen kind="forbidden" />;
  }
  return <LoadFailure error={error} onRetry={onRetry} />;
}

/** The status tabs, in the order the design shows them. */
export const SESSION_FILTERS = [
  "needs_input",
  "running",
  "idle",
  "failed",
] as const satisfies readonly SessionStatus[];
export type SessionFilter = (typeof SESSION_FILTERS)[number];

/** The tab an address names. `cut_off` had a tab of its own; those sessions are idle. */
const filterNamed = (status: unknown) =>
  SESSION_FILTERS.find(
    (name) => name === (status === "cut_off" ? "idle" : status),
  );

/** A tab's count of the sessions listed; `counts.idle` counts the cut-off sessions too. */
function tabCount(
  { counts }: Pick<CountSessionsResponse, "counts">,
  status: SessionFilter | "all",
): number {
  if (status !== "all") return counts[status];
  const { cut_off: _, ...statuses } = counts;
  return Object.values(statuses).reduce((sum, n) => sum + n, 0);
}

/** The tab's sessions an admin cannot see, which the server counts for no one else. */
const hiddenCount = (
  { out_of_view: counts }: CountSessionsResponse,
  status: SessionFilter | "all",
) => (counts ? tabCount({ counts }, status) : 0);

// The tabs whose sessions pile up: the API stops their counts one past 1,000.
const PILED_TABS: readonly (SessionFilter | "all")[] = [
  "all",
  "idle",
  "failed",
];

/** A tab's count as shown: "1,000+" past where the API stopped counting. */
const countText = (count: number, status: SessionFilter | "all") =>
  PILED_TABS.includes(status) ? piledCountText(count) : count;

/**
 * The states someone has to act on: a count above 0 shows as a badge in the
 * status dot's colour, the rest stay quiet numbers.
 */
const FILTER_COUNT_TONE: Partial<Record<SessionFilter, ItemCountTone>> = {
  needs_input: "attention",
  failed: "danger",
};

/** The relation filter's choices past "all", in the design's order. */
const SESSION_RELATIONS = [
  "started",
  "shared",
  "administered",
] as const satisfies readonly SessionRelation[];
export type SessionRelationFilter = (typeof SESSION_RELATIONS)[number];

export interface SessionsSearch {
  /** Absent for every session, so a plain sessions link opens them all. */
  readonly status?: SessionFilter;
  /** Absent for every relation, the API's own default. */
  readonly relation?: SessionRelationFilter;
  /** One agent's sessions; absent for every agent's. */
  readonly agent_id?: string;
  /**
   * With `agent_id`, only its open sessions whose requester left, as the
   * agent's page links to them.
   */
  readonly left?: 1;
  /** Absent on the first page. */
  readonly page?: number;
}

/** Rows on one page of the sessions list. */
export const SESSIONS_PAGE_SIZE = 12;

/**
 * The list's filters as the address holds them; a screen beside the list
 * applies one by navigating to /sessions with these.
 */
export type SessionsFilterState = Omit<SessionsSearch, "page">;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * The address after a filter change: a field left out keeps its value, null
 * clears it, and the page goes back to the first. `left` is of the agent it
 * came with, so another agent, or none, ends it.
 */
export function withSessionsFilter(
  current: SessionsFilterState,
  change: {
    readonly status?: SessionFilter | null;
    readonly relation?: SessionRelationFilter | null;
    readonly agent_id?: string | null;
  },
): SessionsSearch {
  const status =
    change.status === undefined ? current.status : (change.status ?? undefined);
  const relation =
    change.relation === undefined
      ? current.relation
      : (change.relation ?? undefined);
  const agentId =
    change.agent_id === undefined
      ? current.agent_id
      : (change.agent_id ?? undefined);
  return {
    ...(status ? { status } : {}),
    ...(relation ? { relation } : {}),
    ...(agentId ? { agent_id: agentId } : {}),
    ...(current.left && change.agent_id === undefined
      ? { left: current.left }
      : {}),
  };
}

export function sessionsSearch(
  search: Record<string, unknown>,
): SessionsSearch {
  const status = filterNamed(search.status);
  const relation = SESSION_RELATIONS.find((name) => name === search.relation);
  const agentId = search.agent_id;
  const page = pageParam(search.page);
  return {
    ...(status ? { status } : {}),
    ...(relation ? { relation } : {}),
    ...(typeof agentId === "string" && UUID.test(agentId)
      ? {
          agent_id: agentId,
          ...(search.left === 1 ? { left: 1 as const } : {}),
        }
      : {}),
    ...(page ? { page } : {}),
  };
}

export interface SessionSearch {
  /** The side panel's tab; absent for the one that opens first. */
  readonly tab?: SessionDetailTab;
}

export function sessionSearch(search: Record<string, unknown>): SessionSearch {
  return search.tab === "handoffs" ||
    search.tab === "outputs" ||
    search.tab === "activity" ||
    search.tab === "info"
    ? { tab: search.tab }
    : {};
}

/**
 * The sessions page's tabs: every session, each status, and last, for those
 * who may list them, the sessions the cleanup deletes and the conversations
 * hidden, each on a screen of its own.
 */
export function SessionTabs({
  value,
  counts,
  onPick,
}: {
  readonly value: SessionFilter | "all" | "cleanups" | "hidden";
  readonly counts: CountSessionsResponse | undefined;
  /** A status picked, or null for every session. */
  readonly onPick: (status: SessionFilter | null) => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const cleanups = useHasPermission("session.admin_list");
  const { client } = useWerft();
  const hides = useHasPermission("conversation.hide");
  const requests = useQuery({ ...hideRequestsQuery(client), enabled: hides });
  const waiting = requests.data?.length || undefined;
  const row = useRef<HTMLDivElement>(null);
  const counted = Boolean(counts);
  // A phone's row is wider than the page, and its last tab is a screen of its
  // own; the counts widen the tabs once more when they arrive.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the tab changes or the counts arrive
  useEffect(() => {
    row.current
      ?.querySelector<HTMLElement>('[role="tab"][data-state="active"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [value, counted]);
  const trigger =
    "group-data-[variant=line]/tabs-list:h-9.25 group-data-[variant=line]/tabs-list:pb-px group-data-[variant=line]/tabs-list:leading-5";
  return (
    <Tabs
      value={value}
      // The arrows only move between the tabs: the last ones are other screens.
      activationMode="manual"
      onValueChange={(next) =>
        next === "cleanups" || next === "hidden"
          ? void navigate({ to: `/sessions/${next}` })
          : onPick(filterNamed(next) ?? null)
      }
    >
      {/* The rule runs the table's width; the kit's bar, 1px past each tab, sits on it. */}
      <TabsList
        ref={row}
        variant="line"
        aria-label={t("sessionList.filter.label")}
        // Slides sideways with no bar; y stays hidden so the underline's 1px
        // overhang does not scroll.
        className="w-auto justify-start gap-4.5 overflow-x-auto overflow-y-hidden border-b [scrollbar-width:none] max-md:-mx-4 max-md:px-4 md:w-full"
      >
        {(["all", ...SESSION_FILTERS] as const).map((name) => (
          <TabsTrigger
            key={name}
            value={name}
            count={
              counts &&
              countText(
                tabCount(counts, name) + hiddenCount(counts, name),
                name,
              )
            }
            countTone={name === "all" ? undefined : FILTER_COUNT_TONE[name]}
            className={trigger}
          >
            {t(
              name === "all"
                ? "sessionList.filter.all"
                : `sessions.status.${name}`,
            )}
          </TabsTrigger>
        ))}
        {cleanups ? (
          <TabsTrigger value="cleanups" className={trigger}>
            {t("sessionCleanups.nav")}
          </TabsTrigger>
        ) : null}
        {hides ? (
          <TabsTrigger
            value="hidden"
            count={waiting}
            countTone="attention"
            countLabel={
              waiting
                ? t("hiddenConversations.waiting", { count: waiting })
                : undefined
            }
            className={trigger}
          >
            {t("hiddenConversations.nav")}
          </TabsTrigger>
        ) : null}
      </TabsList>
    </Tabs>
  );
}

export function SessionsScreen() {
  const { t } = useI18n();
  // Validated again: the root route passes the raw query through, so an
  // unknown `status` still reaches this route's search.
  const address = sessionsSearch(useSearch({ from: "/authed/sessions" }));
  const tab = address.status ?? "all";
  const { status, relation, agent_id: agentId, left } = address;
  const navigate = useNavigate({ from: "/sessions" });
  const [query, setQuery] = useState("");
  const q = useSearchTerm(query);
  const search = useRef<HTMLInputElement>(null);
  const narrowed = {
    ...(relation ? { relation } : {}),
    ...(agentId ? { agent_id: agentId } : {}),
    ...(left ? { requester_departed: "true" as const } : {}),
    ...(q ? { q } : {}),
  };
  const counts = useSessionCounts(narrowed);
  const listed = counts.data && tabCount(counts.data, tab);
  const hidden = counts.data ? hiddenCount(counts.data, tab) : 0;
  // Everyone else's counts are of the sessions they can see.
  const countsAll = useHasPermission("session.admin_list");
  // A new filter leaves `page` out, so it opens on the first page.
  const go = (next: SessionsSearch) =>
    void navigate({
      search: next,
      // Replace, not push: flipping through the filters would otherwise fill
      // the back button with filter entries.
      replace: true,
    });
  // Each page is its own entry, so the back button returns to the last one.
  const goToPage = useCallback<GoToPage>(
    (page, options) =>
      void navigate({
        search: {
          ...(status ? { status } : {}),
          ...(relation ? { relation } : {}),
          ...(agentId ? { agent_id: agentId } : {}),
          ...(left ? { left } : {}),
          ...(page > 1 ? { page } : {}),
        },
        replace: options?.replace ?? false,
      }),
    [navigate, status, relation, agentId, left],
  );
  const pickRelation = (next: string) =>
    go(
      withSessionsFilter(address, {
        relation: SESSION_RELATIONS.find((name) => name === next) ?? null,
      }),
    );
  // The clear button leaves with the empty state, so focus would fall to
  // the page; it goes back to the search box instead.
  const clear = () => {
    setQuery("");
    go({});
    search.current?.focus();
  };
  return (
    <Page
      title={t("sessionList.adminTitle")}
      description={t(countsAll ? "sessionList.adminIntro" : "sessions.intro")}
    >
      <div className="flex flex-col gap-[var(--werft-space-block)]">
        <div className="flex min-w-0 flex-col gap-4">
          <SessionTabs
            value={tab}
            counts={counts.data}
            onPick={(next) => go(withSessionsFilter(address, { status: next }))}
          />
          {/* 24px under the tabs from md; below it the column's own 16. */}
          <div
            data-slot="list-toolbar"
            className="md:mt-2 flex flex-wrap items-center gap-2"
          >
            <SearchInput
              ref={search}
              type="search"
              aria-label={t("sessionList.search")}
              placeholder={t("sessionList.search")}
              maxLength={SEARCH_MAX}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                if (address.page) goToPage(1, { replace: true });
              }}
              wrapperClassName="w-full max-w-none flex-none sm:w-65"
            />
            <SelectFilter
              label={t("sessionList.relation.label")}
              value={relation ?? "all"}
              onChange={pickRelation}
              options={[
                ["all", t("sessionList.relation.all")],
                ...SESSION_RELATIONS.map(
                  (name) => [name, t(`sessionList.relation.${name}`)] as const,
                ),
              ]}
            />
            <AgentFilter
              value={agentId}
              onChange={(next) =>
                go(withSessionsFilter(address, { agent_id: next }))
              }
            />
          </div>
          {left ? (
            <Alert>
              <AlertDescription>{t("sessionList.departed")}</AlertDescription>
              <AlertActions>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    go(withSessionsFilter(address, { agent_id: null }));
                    search.current?.focus();
                  }}
                >
                  {t("sessionList.departed.clear")}
                </Button>
              </AlertActions>
            </Alert>
          ) : null}
          <SessionsView
            filter={{
              ...(status ? { status } : {}),
              ...narrowed,
            }}
            total={
              // "1,000+" is no total: the pages run on by the list alone.
              counts.isPlaceholderData ||
              listed === undefined ||
              typeof countText(listed, tab) === "string"
                ? undefined
                : listed
            }
            page={address.page ?? 1}
            onPageChange={goToPage}
            onClear={clear}
            note={
              hidden > 0 ? (
                <Text variant="meta" className="flex items-center gap-1.5">
                  <Lock
                    aria-hidden="true"
                    strokeWidth={1.5}
                    className="size-3.5 flex-none"
                  />
                  {hidden === 1
                    ? t("sessionList.hidden.one")
                    : t("sessionList.hidden", {
                        count: countText(hidden, tab),
                      })}
                </Text>
              ) : null
            }
          />
        </div>
      </div>
    </Page>
  );
}

/** Keeps the list and its counts to one agent of those the viewer can see. */
function AgentFilter({
  value,
  onChange,
}: {
  readonly value: string | undefined;
  readonly onChange: (agentId: string | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const agents = useQuery(agentsQuery(client));
  const options = (agents.data?.items ?? []).map(
    ({ id, name }) => [id, name] as const,
  );
  return (
    <SelectFilter
      label={t("sessionList.column.agent")}
      value={value ?? "all"}
      onChange={(next) => onChange(next === "all" ? null : next)}
      options={[
        ["all", t("sessionList.agent.all")],
        ...options,
        // One an address names that the list does not: shown, so it can be cleared.
        ...(value && !options.some(([id]) => id === value)
          ? [
              [
                value,
                t(
                  agents.isPending
                    ? "sessionList.unknown"
                    : "session.agent.hidden",
                ),
              ] as const,
            ]
          : []),
      ]}
    />
  );
}

const statusLists = (client: ApiClient) =>
  [...queryKeysOf(client).sessions, "status"] as const;

/**
 * The session hooks and the approval inbox refresh the full list and the
 * waiting page by their exact keys, which miss the status lists; follow
 * those refreshes so an answered or stopped session leaves its tab.
 */
function useFollowListRefresh() {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  // Never read here, only held in the cache: a refresh of a query the cache
  // does not have tells no one.
  useQuery({ ...waitingSessionsQuery(client), enabled: false });
  useEffect(() => {
    const keys = queryKeysOf(client);
    const followed = new Set([
      hashKey(keys.sessions),
      hashKey(keys.waitingSessions),
    ]);
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "invalidate" &&
        followed.has(event.query.queryHash)
      ) {
        void queryClient.invalidateQueries({ queryKey: statusLists(client) });
        // An invalidated query reports no further invalidation, and the full
        // list (home's) sits unmounted here. It has no staleTime, so it
        // reads again on mount with or without the flag; clearing it keeps
        // the next refresh visible here.
        if (!event.query.isActive()) {
          event.query.setState({ isInvalidated: false });
        }
      }
    });
  }, [client, queryClient]);
}

interface SessionsFilter
  extends Pick<SessionsFilterState, "relation" | "agent_id"> {
  /** One status, or several with commas between, as the API takes them. */
  readonly status?: string;
  readonly admission_state?: string;
  readonly requester_departed?: "true";
  readonly q?: string;
}

/**
 * One query whatever the filters, so a new filter keeps the last answer on
 * screen until its own arrives instead of mounting an empty list.
 */
export function useListedSessions(filter: SessionsFilter) {
  const { client } = useWerft();
  return useInfiniteQuery({
    // Never the full list's own key, which home reads at the API's default
    // page size; under the sessions key, so its refreshes reach these too.
    queryKey: [...statusLists(client), filter],
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/sessions", {
          params: {
            query: {
              ...filter,
              ...(pageParam ? { cursor: pageParam } : {}),
              limit: SESSIONS_PAGE_SIZE,
            },
          },
        }),
      ) as Promise<ListSessionsResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    placeholderData: keepPreviousData,
    refetchInterval: readOnceMore(),
    retry: false,
  });
}

/** The tabs' numbers, for the filters the list is read with. */
export function sessionCountsQuery(
  client: ApiClient,
  filter: Omit<SessionsFilter, "status">,
) {
  return {
    queryKey: [...statusLists(client), "counts", filter],
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions/counts", { params: { query: filter } }),
      ) as Promise<CountSessionsResponse>,
    refetchInterval: readOnceMore(),
    retry: false,
  };
}

export function useSessionCounts(filter: Omit<SessionsFilter, "status"> = {}) {
  const { client } = useWerft();
  // Here, read whatever the tab: the counts follow every list refresh, and
  // so does the filtered list under the same key.
  useFollowListRefresh();
  return useQuery({
    ...sessionCountsQuery(client, filter),
    // The tabs keep their numbers, and so their widths, until the new ones come.
    placeholderData: keepPreviousData,
  });
}

/** The caller's sessions for the filters picked, a page at a time. */
function SessionsView({
  filter,
  total,
  page,
  onPageChange,
  onClear,
  note,
}: {
  /** Under the rows, or under the words that say there are none. */
  readonly note: ReactNode;
  readonly filter: SessionsFilter;
  /** The tab's count, for the same relation and search. */
  readonly total: number | undefined;
  readonly page: number;
  readonly onPageChange: GoToPage;
  readonly onClear: () => void;
}) {
  const { t } = useI18n();
  const sessions = useListedSessions(filter);
  const read = sessions.data?.pages.some((one) => one.items.length > 0);
  // The last filter's rows stay while the new filter is read, marked busy;
  // the fade waits a moment so a quick answer never flickers.
  const stale = sessions.isPlaceholderData;
  const listed = useCursorPage({
    list: sessions,
    page,
    pageSize: SESSIONS_PAGE_SIZE,
    total,
    stale,
    onPageChange,
  });
  const busy = stale || listed.busy;

  if (sessions.isPending || (stale && !read)) {
    return <StatusScreen kind="loading" />;
  }
  if (sessions.error && !read) {
    return loadError(sessions.error, () => void sessions.refetch());
  }
  if (!read) {
    return (
      <>
        {filter.relation || filter.agent_id || filter.q ? (
          <EmptyState
            className="w-full"
            title={t("sessionList.noMatch")}
            description={t("sessionList.noMatchHint")}
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onClear}
              >
                {t("sessionList.clearFilters")}
              </Button>
            }
          />
        ) : (
          <EmptyState
            title={
              filter.status === undefined
                ? t("sessions.empty")
                : t("sessionList.filter.empty")
            }
          />
        )}
        {note}
      </>
    );
  }
  return (
    <div
      aria-busy={busy}
      data-busy={busy}
      className="flex flex-col items-start gap-4 transition-opacity data-[busy=true]:opacity-60 data-[busy=true]:delay-150"
    >
      <SessionsOverview sessions={listed.items} />
      {isApiError(sessions.error, "FORBIDDEN") ? (
        // Asking again would be refused again: say who may see it instead.
        <StatusScreen kind="forbidden" />
      ) : (
        <CursorListFailure list={sessions} page={listed} />
      )}
      {note}
      {/* The last filter's pages would lead past the new one's rows. */}
      {!stale && isPaged(listed) ? <ListPagination list={listed} /> : null}
    </div>
  );
}

/** Why the signed-in credential may not take each session action. */
export function useUnavailable(): SessionActionProps["unavailable"] {
  const answer = useScopeReason("sessions:approve");
  const control = useScopeReason("sessions:control");
  const send = useScopeReason("sessions:write");
  return {
    ...(answer ? { answer } : {}),
    ...(control ? { control } : {}),
    ...(send ? { send } : {}),
  };
}

const SESSION_REFUSALS = {
  admin_terminated: "session.adminStop.refused",
  agent_deleted: "session.agentDeleted",
  restricted_by_admin: "guard.restricted",
  share_view_only: "session.viewOnly",
} as const;

export function SessionDetailScreen() {
  const { t, locale } = useI18n();
  const { id } = useParams({ from: "/authed/sessions/$id" });
  const { tab } = sessionSearch(useSearch({ from: "/authed/sessions/$id" }));
  const navigate = useNavigate({ from: "/sessions/$id" });
  const unavailable = useUnavailable();
  const agentStop = useAgentStopOnSession(id);
  const budgetZero = useBudgetZeroOnSession(id);
  const watching = useSessionWatching(id);
  // Interrupting is not among them: whoever may write may also stop a turn.
  const session = useSession(id).data;
  const control = useControlReason(session);
  const viewOnly =
    session?.view_only === true ? t("session.viewOnly") : undefined;
  const why = viewOnly ?? control;
  const withheld: SessionActionProps["unavailable"] = {
    ...(session?.controllable === false && why
      ? { pause: why, resume: why, restart: why, terminate: why, recover: why }
      : {}),
    // Whoever started it still stops it, and does nothing more.
    ...(viewOnly && {
      send: viewOnly,
      resume: viewOnly,
      restart: viewOnly,
      recover: viewOnly,
    }),
    ...(viewOnly && session?.controllable === false && { interrupt: viewOnly }),
  };
  const principal = useMe()?.principal;
  const phoneHeaderSlot = usePhoneHeaderSlot();
  const longAway = useBackAfterLong(id);
  return (
    // The screen fills the shell's main area, so the chat reaches the bottom.
    <div className="flex flex-1 flex-col">
      <ToastProvider dismissLabel={t("common.dismiss")}>
        <SessionDetail
          id={id}
          routineSchedule={({ schedule, time_zone }) =>
            scheduleText(t, locale, schedule, time_zone)
          }
          budgetLink={budgetZero.link}
          setsBudget={budgetZero.sets}
          budgetZeroSaid={budgetZero.said}
          longAway={longAway}
          phoneHeaderSlot={phoneHeaderSlot}
          viewerUserId={principal?.kind === "user" ? principal.id : undefined}
          tab={tab}
          onTabChange={(next) =>
            void navigate({
              search: (rest) => ({ ...rest, tab: next }),
              replace: true,
            })
          }
          loading={<StatusScreen kind="loading" />}
          renderError={loadError}
          panel={(session, report) => (
            <SessionOutputsPanel session={session} onSummary={report} />
          )}
          notice={(session) => (
            <>
              {agentStop.notice}
              {budgetZero.notice}
              {session ? <AdminStopNotice session={session} /> : null}
              {session ? <SessionTaskNotice session={session} /> : null}
              {session ? <SessionHideRequest sessionId={id} /> : null}
            </>
          )}
          menu={<SessionMenu key={id} sessionId={id} />}
          hidden={(notFound) => (
            <HiddenSession sessionId={id} notFound={notFound} />
          )}
          info={(session) => <SessionTaskRules session={session} />}
          finishedNote={(session) => <SessionTaskClosed session={session} />}
          watching={watching}
          shareAction={(session, share) => (
            <SessionShareAction session={session} share={share} />
          )}
          dockerGuide={<DockerGuide />}
          noApproverAction={(session) =>
            session.agent ? (
              <NoApproverAdminsLink agentId={session.agent.id} />
            ) : null
          }
          unavailable={{
            ...budgetZero.unavailable,
            ...agentStop.unavailable,
            ...withheld,
            ...unavailable,
          }}
          refusal={(error) =>
            reasonCode(error) === "agent_budget_zero"
              ? budgetZeroRefusal(t)
              : t(reasonKey(error, SESSION_REFUSALS) ?? errorKey(error.code))
          }
        />
      </ToastProvider>
    </div>
  );
}
