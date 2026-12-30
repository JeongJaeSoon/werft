import {
  hashKey,
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  useLocation,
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
import {
  LISTED_ENDED_ADMISSION_STATES,
  LISTED_OPEN_ADMISSION_STATES,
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
  cn,
  EmptyState,
  Page,
  SearchInput,
  Tabs,
  TabsList,
  TabsTrigger,
  Text,
} from "@werft-ai/ui";
import { Lock } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { agentsQuery } from "../api/queries.ts";
import { useHasPermission, useMe, useScopeReason } from "../auth/guard.tsx";
import {
  budgetZeroRefusal,
  useBudgetZeroOnSession,
} from "../components/budget-zero.tsx";
import { DockerGuide } from "../components/docker-guide.tsx";
import { hideRequestsQuery } from "../components/hidden-conversation.tsx";
import {
  COUNT_STOPS,
  CursorListFailure,
  type GoTo,
  isPaged,
  LIST_READ,
  ListPagination,
  useCursorPage,
  useListFrom,
} from "../components/list-pages.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { NoApproverAdminsLink } from "../components/no-approver-admins-link.tsx";
import {
  HiddenSession,
  SessionHideRequest,
  useSessionHideMenu,
} from "../components/own-conversation-hiding.tsx";
import { usePhoneHeaderSlot } from "../components/phone-header-slot.tsx";
import { reasonCode, reasonKey } from "../components/refusal.ts";
import { SEARCH_MAX, useSearchTerm } from "../components/search-term.ts";
import { SelectFilter } from "../components/select-filter.tsx";
import { useCleanupCounts } from "../components/session-cleanup-counts.ts";
import { useBackAfterLong } from "../components/session-seen.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { TAB_ROW, useActiveTabInView } from "../components/tab-row.ts";
import { ToastProvider } from "../components/toast.tsx";
import { useOpened } from "../components/window-steps.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import { scheduleText } from "./agent-detail/routines.tsx";
import { SessionAddressAsk } from "./session-address-ask.tsx";
import { AdminStopNotice } from "./session-admin-stop.tsx";
import {
  useAgentStopOnSession,
  useControlReason,
} from "./session-agent-stop.tsx";
import { CarryFoot, carryOnItem } from "./session-carry.tsx";
import {
  StopSessionById,
  useSessionEmergencyStop,
} from "./session-emergency-stop.tsx";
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
  "ended",
] as const satisfies readonly (SessionStatus | "ended")[];
export type SessionFilter = (typeof SESSION_FILTERS)[number];

const OPEN = LISTED_OPEN_ADMISSION_STATES.join(",");
const ENDED = LISTED_ENDED_ADMISSION_STATES.join(",");

/**
 * What each tab asks the API for. A session closed or stopped can read `idle`
 * too; it waits for nothing, so it is under its own tab.
 */
export const TAB_READ = {
  needs_input: { status: "needs_input" },
  running: { status: "running" },
  idle: { status: "idle", admission_state: OPEN },
  failed: { status: "failed" },
  ended: { admission_state: ENDED },
} as const satisfies Record<SessionFilter, SessionsFilter>;

/** The tab an address names. `cut_off` had a tab of its own; those sessions are idle. */
const filterNamed = (status: unknown) =>
  SESSION_FILTERS.find(
    (name) => name === (status === "cut_off" ? "idle" : status),
  );

type StatusCounts = CountSessionsResponse["counts"];
type TabNumbers = Readonly<Record<SessionFilter | "all" | "queued", number>>;

/** Each tab's number, from the counts of the open sessions and of the ended. */
function tabNumbers(open: StatusCounts, ended: StatusCounts): TabNumbers {
  // `idle` counts the cut-off sessions too.
  const sum = ({ cut_off: _, ...statuses }: StatusCounts) =>
    Object.values(statuses).reduce((total, n) => total + n, 0);
  const both = (status: SessionStatus) => open[status] + ended[status];
  return {
    all: sum(open) + sum(ended),
    queued: both("queued"),
    needs_input: both("needs_input"),
    running: both("running"),
    idle: open.idle,
    failed: both("failed"),
    ended: sum(ended),
  };
}

export interface SessionTabCounts {
  /** Of the sessions listed. */
  readonly listed: TabNumbers;
  /** Of those an owner cannot see, which the server counts for no one else. */
  readonly hidden: TabNumbers | undefined;
}

// The tabs whose sessions pile up: the API stops their counts one past 1,000.
const PILED_TABS: readonly (SessionFilter | "all")[] = [
  "all",
  "idle",
  "failed",
  "ended",
];

/** A tab's count as shown: "1,000+" past where the API stopped counting. */
const countText = (count: number, status: SessionFilter | "all") =>
  PILED_TABS.includes(status) ? piledCountText(count) : count;

/** The relation filter's choices past "all", in the design's order. */
const SESSION_RELATIONS = [
  "started",
  "shared",
  "assigned",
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
  /** What a figure of the overview counts, in place of a status. */
  readonly pick?: SessionsPick;
}

const SESSIONS_PICKS = ["finished", "failed", "waiting", "replies"] as const;
export type SessionsPick = (typeof SESSIONS_PICKS)[number];

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * The address after a filter change: a field left out keeps its value, null
 * clears it. The list's `from` is not carried over, so it opens on the first
 * page. `left` is of the agent it came with, so another agent, or none, ends
 * it.
 */
export function withSessionsFilter(
  current: SessionsSearch,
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
  const pick = SESSIONS_PICKS.find((name) => name === search.pick);
  const status = pick ? undefined : filterNamed(search.status);
  const relation = SESSION_RELATIONS.find((name) => name === search.relation);
  const agentId = search.agent_id;
  return {
    ...(pick ? { pick } : {}),
    ...(status ? { status } : {}),
    ...(relation ? { relation } : {}),
    ...(typeof agentId === "string" && UUID.test(agentId)
      ? {
          agent_id: agentId,
          ...(search.left === 1 ? { left: 1 as const } : {}),
        }
      : {}),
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
  readonly counts: SessionTabCounts | undefined;
  /** A status picked, or null for every session. */
  readonly onPick: (status: SessionFilter | null) => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const cleanups = useHasPermission("session.workspace_list");
  const { client } = useWerft();
  const hides = useHasPermission("conversation.hide");
  const requests = useQuery({ ...hideRequestsQuery(client), enabled: hides });
  const waiting = requests.data?.length || undefined;
  const kept = useCleanupCounts();
  const expiring = kept && kept.notified + kept.deleted + kept.purging;
  const row = useActiveTabInView(value, counts ? "counted" : "");
  const trigger = "group-data-[variant=line]/tabs-list:h-9.25";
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
        className={cn(TAB_ROW, "gap-4.5")}
      >
        {(["all", ...SESSION_FILTERS] as const).map((name) => (
          <TabsTrigger
            key={name}
            value={name}
            count={
              counts &&
              (countText(
                counts.listed[name] + (counts.hidden?.[name] ?? 0),
                name,
              ) ||
                undefined)
            }
            className={trigger}
          >
            {t(
              name === "all"
                ? "sessionList.filter.all"
                : name === "ended"
                  ? "mySessions.tab.ended"
                  : `sessions.status.${name}`,
            )}
          </TabsTrigger>
        ))}
        {cleanups ? (
          <TabsTrigger
            value="cleanups"
            count={expiring || undefined}
            className={trigger}
          >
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
  const counts = useSessionTabCounts(narrowed);
  const listed = counts.data?.listed[tab];
  const hidden = counts.data?.hidden?.[tab] ?? 0;
  // Everyone else's counts are of the sessions they can see.
  const countsAll = useHasPermission("session.workspace_list");
  const stopsById = useHasPermission("session.execution_revoke");
  const [from, goTo] = useListFrom();
  // A new filter leaves `from` out, so it opens on the first page.
  const go = (next: SessionsSearch) =>
    void navigate({
      search: next,
      // Replace, not push: flipping through the filters would otherwise fill
      // the back button with filter entries.
      replace: true,
    });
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
      actions={
        stopsById ? (
          <ToastProvider dismissLabel={t("common.dismiss")}>
            <StopSessionById />
          </ToastProvider>
        ) : undefined
      }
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
            className="flex flex-wrap items-center gap-2.5 max-md:grid max-md:grid-cols-2 max-md:*:w-full max-md:*:max-w-none max-md:[&>:first-child]:col-span-2 md:mt-2 md:[&>*+*]:w-49.5 [&_[data-slot=native-select-wrapper]]:w-full"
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
                if (from > 1) goTo(1, { replace: true });
              }}
              wrapperClassName="w-full max-w-none flex-none md:w-60.5"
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
              ...(status ? TAB_READ[status] : {}),
              ...narrowed,
            }}
            count={
              counts.isPlaceholderData || listed === undefined
                ? {}
                : // "1,000+" is no total: the pages run on by the list alone.
                  typeof countText(listed, tab) === "string"
                  ? { over: COUNT_STOPS }
                  : { total: listed }
            }
            from={from}
            goTo={goTo}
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

interface SessionsFilter extends Pick<SessionsSearch, "relation" | "agent_id"> {
  /** One status, or several with commas between, as the API takes them. */
  readonly status?: string;
  readonly admission_state?: string;
  readonly requester_departed?: "true";
  readonly finished_since?: string;
  readonly failed_since?: string;
  readonly long_wait?: "true";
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
              limit: LIST_READ,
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

/** The sessions' counts, for the filters the list is read with. */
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
    // The tabs keep their numbers, and so their widths, until the new ones come.
    placeholderData: keepPreviousData,
  };
}

/** Every tab's number, once both of the counts they are made of are read. */
export function useSessionTabCounts(
  filter: Omit<SessionsFilter, "status" | "admission_state"> = {},
): {
  readonly data: SessionTabCounts | undefined;
  readonly isPlaceholderData: boolean;
} {
  const { client } = useWerft();
  // Here, read whatever the tab: the counts follow every list refresh, and
  // so does the filtered list under the same key.
  useFollowListRefresh();
  const open = useQuery(
    sessionCountsQuery(client, { ...filter, admission_state: OPEN }),
  );
  const ended = useQuery(
    sessionCountsQuery(client, { ...filter, admission_state: ENDED }),
  );
  return {
    data:
      open.data && ended.data
        ? {
            listed: tabNumbers(open.data.counts, ended.data.counts),
            hidden:
              open.data.out_of_view && ended.data.out_of_view
                ? tabNumbers(open.data.out_of_view, ended.data.out_of_view)
                : undefined,
          }
        : undefined,
    isPlaceholderData: open.isPlaceholderData || ended.isPlaceholderData,
  };
}

/** The caller's sessions for the filters picked, a page at a time. */
export function SessionsView({
  filter,
  count = {},
  from,
  goTo,
  onClear,
  note,
}: {
  /** Under the rows, or under the words that say there are none. */
  readonly note?: ReactNode;
  readonly filter: SessionsFilter;
  /** The tab's count, for the same relation and search. */
  readonly count?: { readonly total?: number; readonly over?: number };
  readonly from: number;
  readonly goTo: GoTo;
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
    from,
    ...count,
    stale,
    goTo,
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
      className="flex min-w-0 flex-col gap-4 transition-opacity data-[busy=true]:opacity-60 data-[busy=true]:delay-150"
    >
      <SessionsOverview sessions={listed.items} paged={isPaged(listed)} />
      {isApiError(sessions.error, "FORBIDDEN") ? (
        // Asking again would be refused again: say who may see it instead.
        <StatusScreen kind="forbidden" />
      ) : (
        <CursorListFailure list={sessions} />
      )}
      {note}
      {/* The last filter's pages would lead past the new one's rows. */}
      {stale ? null : <ListPagination list={listed} />}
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
  terminated: "session.adminStop.refused",
  agent_deleted: "session.agentDeleted",
  restricted_by_policy: "guard.restricted",
  share_view_only: "session.viewOnly.send",
} as const;

export function SessionDetailScreen() {
  const { t } = useI18n();
  return (
    // The screen fills the shell's main area, so the chat reaches the bottom.
    <div className="flex flex-1 flex-col">
      <ToastProvider dismissLabel={t("common.dismiss")}>
        <OpenSession />
      </ToastProvider>
    </div>
  );
}

function OpenSession() {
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
    session?.view_only === true ? t("session.viewOnly.control") : undefined;
  const why = viewOnly ?? control;
  const withheld: SessionActionProps["unavailable"] = {
    ...(session?.controllable === false && why
      ? { pause: why, resume: why, restart: why, terminate: why, recover: why }
      : {}),
    // Whoever started it still stops it, and does nothing more.
    ...(viewOnly && {
      send: t("session.viewOnly.send"),
      resume: viewOnly,
      restart: viewOnly,
      recover: viewOnly,
    }),
    ...(viewOnly && session?.controllable === false && { interrupt: viewOnly }),
  };
  const principal = useMe()?.principal;
  const phoneHeaderSlot = usePhoneHeaderSlot();
  const longAway = useBackAfterLong(id);
  // What a link to one of the session's requests carries after `#request=`.
  const requestId = useLocation({
    select: ({ hash }) =>
      new URLSearchParams(hash.replace(/^#/, "")).get("request") ?? undefined,
  });
  const info = useOpened("panel");
  const hiding = useSessionHideMenu(id);
  const stop = useSessionEmergencyStop(session);
  return (
    <>
      <SessionDetail
        id={id}
        routineSchedule={({ schedule, time_zone }) =>
          scheduleText(t, locale, schedule, time_zone)
        }
        budgetLink={budgetZero.link}
        setsBudget={budgetZero.sets}
        budgetZeroSaid={budgetZero.said}
        longAway={longAway}
        requestId={requestId}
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
        panelOpen={info.open}
        onPanelOpenChange={info.setOpen}
        panel={(session, report) => (
          <SessionOutputsPanel session={session} onSummary={report} />
        )}
        notice={(session) => (
          <>
            {session ? stop.notice : null}
            {agentStop.notice}
            {budgetZero.notice}
            {session ? <AdminStopNotice session={session} /> : null}
            {session ? <SessionTaskNotice session={session} /> : null}
            {session ? <SessionHideRequest sessionId={id} /> : null}
          </>
        )}
        menu={{
          beforeEnd: carryOnItem(session),
          items: hiding.items,
          adminItems:
            hiding.adminItems || stop.item
              ? (close) => (
                  <>
                    {hiding.adminItems?.(close)}
                    {stop.item?.(close)}
                  </>
                )
              : undefined,
        }}
        hidden={(notFound) => (
          <HiddenSession sessionId={id} notFound={notFound} />
        )}
        info={(session) => <SessionTaskRules session={session} />}
        finishedNote={(session) => <SessionTaskClosed session={session} />}
        watching={watching}
        shareAction={(session, share) => (
          <SessionShareAction session={session} share={share} />
        )}
        carryOn={(session) => <CarryFoot session={session} />}
        dockerGuide={<DockerGuide />}
        noApproverAction={(session) =>
          session.agent ? (
            <NoApproverAdminsLink agentId={session.agent.id} />
          ) : null
        }
        addressAsk={(ask) =>
          session?.agent ? (
            <SessionAddressAsk
              agentId={session.agent.id}
              ask={ask}
              over={session.admission_state === "closed"}
            />
          ) : null
        }
        unavailable={{
          ...budgetZero.unavailable,
          ...agentStop.unavailable,
          ...stop.unavailable,
          ...withheld,
          ...unavailable,
        }}
        refusal={(error) =>
          reasonCode(error) === "agent_budget_zero"
            ? budgetZeroRefusal(t)
            : t(reasonKey(error, SESSION_REFUSALS) ?? errorKey(error.code))
        }
      />
      {hiding.dialog}
      {stop.dialog}
    </>
  );
}
