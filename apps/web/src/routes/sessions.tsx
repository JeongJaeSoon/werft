import {
  hashKey,
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Link,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  CountSessionsResponse,
  ListSessionsResponse,
  SessionRelation,
  SessionStatus,
} from "@werft-ai/contracts";
import { queryKeysOf, readOnceMore } from "@werft-ai/core";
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
  Link as TextLink,
} from "@werft-ai/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  useHasPermission,
  useMe,
  useRole,
  useScopeReason,
} from "../auth/guard.tsx";
import {
  budgetZeroRefusal,
  useBudgetZeroOnSession,
} from "../components/budget-zero.tsx";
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
import { usePhoneHeaderSlot } from "../components/phone-header-slot.tsx";
import { reasonCode, reasonKey } from "../components/refusal.ts";
import { SEARCH_MAX, useSearchTerm } from "../components/search-term.ts";
import { SelectFilter } from "../components/select-filter.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import { AdminStopNotice } from "./session-admin-stop.tsx";
import {
  useAgentStopOnSession,
  useControlReason,
} from "./session-agent-stop.tsx";
import { SessionOutputsPanel } from "./session-outputs.tsx";
import { SessionsOverview } from "./session-overview.tsx";
import { SessionShareAction } from "./session-share-change.tsx";
import { SessionTaskClosing } from "./session-task.tsx";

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
  "cut_off",
  "stopped",
  "failed",
] as const satisfies readonly (SessionStatus | "cut_off")[];
export type SessionFilter = (typeof SESSION_FILTERS)[number];

/**
 * A tab's query. The idle tab leaves out the sessions the cut-off tab lists,
 * so the tabs never share a row.
 */
function statusQuery(status: SessionFilter) {
  if (status === "cut_off") {
    return { status: "idle", last_turn_cut_off: "true" } as const;
  }
  if (status === "idle") {
    return { status, last_turn_cut_off: "false" } as const;
  }
  return { status };
}

/** A tab's count of the sessions listed; `counts.idle` counts the cut-off sessions too. */
function tabCount(
  { counts }: Pick<CountSessionsResponse, "counts">,
  status: SessionFilter | "all",
): number {
  if (status === "all") {
    const { cut_off: _, ...statuses } = counts;
    return Object.values(statuses).reduce((sum, n) => sum + n, 0);
  }
  // A server older than cut_off leaves it out: none are cut off then.
  return status === "idle"
    ? counts.idle - (counts.cut_off ?? 0)
    : counts[status];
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
  "cut_off",
  "stopped",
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
  cut_off: "danger",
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
  /** Absent on the first page. */
  readonly page?: number;
  /**
   * With `left`, only this agent's open sessions whose requester left, as the
   * agent's page links to them.
   */
  readonly agent?: string;
  readonly left?: 1;
}

/** Rows on one page of the sessions list. */
export const SESSIONS_PAGE_SIZE = 15;

/**
 * The list's filters as the address holds them; a screen beside the list
 * applies one by navigating to /sessions with these.
 */
export type SessionsFilterState = Pick<
  SessionsSearch,
  "status" | "relation" | "agent" | "left"
>;

/**
 * The address after a filter change: a field left out keeps its value, null
 * clears it, and the page goes back to the first.
 */
export function withSessionsFilter(
  current: SessionsFilterState,
  change: {
    readonly status?: SessionFilter | null;
    readonly relation?: SessionRelationFilter | null;
  },
): SessionsSearch {
  const status =
    change.status === undefined ? current.status : (change.status ?? undefined);
  const relation =
    change.relation === undefined
      ? current.relation
      : (change.relation ?? undefined);
  return {
    ...(status ? { status } : {}),
    ...(relation ? { relation } : {}),
    ...(current.agent && current.left
      ? { agent: current.agent, left: current.left }
      : {}),
  };
}

export function sessionsSearch(
  search: Record<string, unknown>,
): SessionsSearch {
  const status = SESSION_FILTERS.find((name) => name === search.status);
  const relation = SESSION_RELATIONS.find((name) => name === search.relation);
  const page = pageParam(search.page);
  const agent =
    typeof search.agent === "string" && AGENT_ID.test(search.agent)
      ? search.agent
      : undefined;
  return {
    ...(status ? { status } : {}),
    ...(relation ? { relation } : {}),
    ...(page ? { page } : {}),
    ...(agent && search.left === 1 ? { agent, left: 1 as const } : {}),
  };
}

const AGENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SessionSearch {
  /** The side panel's tab; absent for the outputs, which open first. */
  readonly tab?: SessionDetailTab;
}

export function sessionSearch(search: Record<string, unknown>): SessionSearch {
  return search.tab === "outputs" ||
    search.tab === "activity" ||
    search.tab === "info"
    ? { tab: search.tab }
    : {};
}

/**
 * The sessions page's tabs: every session, each status, and last, for those
 * who may list them, the sessions the cleanup deletes, on a screen of its own.
 */
export function SessionTabs({
  value,
  counts,
  onPick,
}: {
  readonly value: SessionFilter | "all" | "cleanups";
  readonly counts: CountSessionsResponse | undefined;
  /** A status picked, or null for every session. */
  readonly onPick: (status: SessionFilter | null) => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const cleanups = useHasPermission("session.admin_list");
  // A server older than cut_off ignores the filter, so its tab would list
  // every idle session; it waits for one that counts.
  const statuses = SESSION_FILTERS.filter(
    (name) =>
      name !== "cut_off" ||
      counts?.counts.cut_off !== undefined ||
      counts === undefined,
  );
  const statusLabel = (name: SessionFilter) =>
    name === "cut_off"
      ? t("session.status.ownershipLost")
      : t(`sessions.status.${name}`);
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
      // The arrows only move between the tabs: the last one is another screen.
      activationMode="manual"
      onValueChange={(next) =>
        next === "cleanups"
          ? void navigate({ to: "/sessions/cleanups" })
          : onPick(SESSION_FILTERS.find((name) => name === next) ?? null)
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
        {["all" as const, ...statuses].map((name) => (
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
            {name === "all" ? t("sessionList.filter.all") : statusLabel(name)}
          </TabsTrigger>
        ))}
        {cleanups ? (
          <TabsTrigger value="cleanups" className={trigger}>
            {t("sessionCleanups.nav")}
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
  const relation = address.relation;
  const navigate = useNavigate({ from: "/sessions" });
  const [query, setQuery] = useState("");
  const q = useSearchTerm(query);
  const search = useRef<HTMLInputElement>(null);
  const departedOf = address.agent;
  const counts = useSessionCounts(relation, q, departedOf);
  const listed = counts.data && tabCount(counts.data, tab);
  const hidden = counts.data ? hiddenCount(counts.data, tab) : 0;
  // A new filter leaves `page` out, so it opens on the first page.
  const go = (next: SessionsSearch) =>
    void navigate({
      search: next,
      // Replace, not push: flipping through the filters would otherwise fill
      // the back button with filter entries.
      replace: true,
    });
  const { status, relation: kept, left } = address;
  // Each page is its own entry, so the back button returns to the last one.
  const goToPage = useCallback<GoToPage>(
    (page, options) =>
      void navigate({
        search: {
          ...withSessionsFilter(
            {
              ...(status ? { status } : {}),
              ...(kept ? { relation: kept } : {}),
              ...(departedOf && left ? { agent: departedOf, left } : {}),
            },
            {},
          ),
          ...(page > 1 ? { page } : {}),
        },
        replace: options?.replace ?? false,
      }),
    [navigate, status, kept, departedOf, left],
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
    <Page title={t("sessionList.adminTitle")} description={t("sessions.intro")}>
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
          </div>
          {departedOf ? (
            <Alert>
              <AlertDescription>{t("sessionList.departed")}</AlertDescription>
              <AlertActions>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const { agent: _, left: __, ...rest } = address;
                    go(withSessionsFilter(rest, {}));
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
              ...(tab === "all" ? {} : { status: tab }),
              ...(relation ? { relation } : {}),
              ...(q ? { q } : {}),
              ...(departedOf ? { departedOf } : {}),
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
          />
          {hidden > 0 ? (
            <Text variant="meta">
              {hidden === 1
                ? t("sessionList.hidden.one")
                : t("sessionList.hidden", { count: countText(hidden, tab) })}
            </Text>
          ) : null}
        </div>
      </div>
    </Page>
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

interface SessionsFilter {
  readonly status?: SessionFilter;
  readonly relation?: SessionRelationFilter;
  readonly q?: string;
  /** Only this agent's open sessions whose requester left. */
  readonly departedOf?: string;
}

const departedQuery = (departedOf: string | undefined) =>
  departedOf
    ? { agent_id: departedOf, requester_departed: "true" as const }
    : {};

/**
 * One query whatever the filters, so a new filter keeps the last answer on
 * screen until its own arrives instead of mounting an empty list.
 */
function useListedSessions(filter: SessionsFilter) {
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
              ...(filter.status ? statusQuery(filter.status) : {}),
              ...(filter.relation ? { relation: filter.relation } : {}),
              ...(filter.q ? { q: filter.q } : {}),
              ...departedQuery(filter.departedOf),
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

/** The tabs' numbers, for the relation and search the list is read with. */
function sessionCountsQuery(
  client: ApiClient,
  relation: SessionRelationFilter | undefined,
  q: string | undefined,
  departedOf?: string,
) {
  const filter = {
    ...(relation ? { relation } : {}),
    ...(q ? { q } : {}),
    ...departedQuery(departedOf),
  };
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

export function useSessionCounts(
  relation: SessionRelationFilter | undefined,
  q: string | undefined,
  departedOf?: string,
) {
  const { client } = useWerft();
  // Here, read whatever the tab: the counts follow every list refresh, and
  // so does the filtered list under the same key.
  useFollowListRefresh();
  return useQuery({
    ...sessionCountsQuery(client, relation, q, departedOf),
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
}: {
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
    if (filter.relation || filter.q || filter.departedOf) {
      return (
        <EmptyState
          className="w-full"
          title={t("sessionList.noMatch")}
          description={t("sessionList.noMatchHint")}
          action={
            <Button type="button" variant="outline" size="sm" onClick={onClear}>
              {t("sessionList.clearFilters")}
            </Button>
          }
        />
      );
    }
    return (
      <EmptyState
        title={
          filter.status === undefined
            ? t("sessions.empty")
            : t("sessionList.filter.empty")
        }
      />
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
} as const;

export function SessionDetailScreen() {
  const { t } = useI18n();
  const { id } = useParams({ from: "/authed/sessions/$id" });
  const { tab } = sessionSearch(useSearch({ from: "/authed/sessions/$id" }));
  const navigate = useNavigate({ from: "/sessions/$id" });
  const unavailable = useUnavailable();
  const agentStop = useAgentStopOnSession(id);
  const budgetZero = useBudgetZeroOnSession(id);
  // Interrupting is not among them: whoever may write may also stop a turn.
  const session = useSession(id).data;
  const why = useControlReason(session);
  const withheld: SessionActionProps["unavailable"] =
    session?.controllable === false && why
      ? { pause: why, resume: why, restart: why, terminate: why, recover: why }
      : {};
  const principal = useMe()?.principal;
  // The admin side's session list is a workspace admin's screen to work in.
  const admin = useRole() === "admin";
  const phoneHeaderSlot = usePhoneHeaderSlot();
  return (
    // The screen fills the shell's main area, so the chat reaches the bottom.
    <div className="flex flex-1 flex-col">
      <SessionDetail
        adminView={
          admin
            ? (label) => (
                <TextLink asChild className="font-normal">
                  <Link to="/sessions">{label}</Link>
                </TextLink>
              )
            : undefined
        }
        id={id}
        budgetLink={budgetZero.link}
        setsBudget={budgetZero.sets}
        budgetZeroSaid={budgetZero.said}
        phoneHeaderSlot={phoneHeaderSlot}
        viewerUserId={principal?.kind === "user" ? principal.id : undefined}
        tab={tab ?? "outputs"}
        onTabChange={(next) =>
          void navigate({
            search: ({ tab: _, ...rest }) =>
              next === "outputs" ? rest : { ...rest, tab: next },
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
            {session ? <SessionTaskClosing session={session} /> : null}
          </>
        )}
        shareAction={(session, share) => (
          <SessionShareAction session={session} share={share} />
        )}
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
    </div>
  );
}
