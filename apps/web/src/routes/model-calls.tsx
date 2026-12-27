import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ApiError, unwrap } from "@werft-ai/client";
import type {
  ModelCall,
  ModelCallBusyResponse,
  ModelCallConnectionsResponse,
  ModelCallDetailResponse,
  ModelCallDurationResponse,
  ModelCallFindResponse,
  ModelCallListResponse,
  ModelCallPeriodName,
  ModelCallSummaryResponse,
  UsageSummaryScope,
} from "@werft-ai/contracts";
import { administeredAgentsQuery, scopedKey } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  barsOf,
  CALL_CARD,
  CallDetail,
  CallFacets,
  CallGraph,
  CallList,
  type CallPicks,
  type CallRange,
  CallSummary,
  CallTools,
  chipsOf,
  clock,
  dateWords,
  figuresOf,
  intervalWords,
  NO_PICKS,
  pastedAs,
  QUICK_RESULTS,
  quickOf,
  spellsOf,
  toggled,
  useCallsMessages,
  whenWords,
  wholeNumber,
} from "@werft-ai/react/components";
import {
  APP_NAV_BESIDE,
  APP_NAV_ROOMY,
  Button,
  cn,
  EmptyState,
  Link as FileLink,
  linkVariants,
  PHONE_QUERY,
  SegmentedControl,
  SegmentedControlItem,
  Sheet,
  SheetContent,
  useMediaQuery,
} from "@werft-ai/ui";
import { Download, Lock } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { useFiguresDetailed } from "../components/figures-detailed.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { useOpened } from "../components/window-steps.tsx";
import { INSTALLATION_READ } from "./execution-now.tsx";
import {
  DEFAULT_PERIOD,
  filtersOf,
  type ModelCallsSearch,
  modelCallsSearch,
  PERIOD_NAMES,
  picksOf,
  rangeQuery,
  searchOfPicks,
} from "./model-calls-search.ts";

const STALE_MS = 60_000;
const PAGE = 50;
/** A call is a card there, several lines high. */
const PHONE_PAGE = 20;
/** The period to try next where one has no call. */
const WIDER: Partial<Record<ModelCallPeriodName, ModelCallPeriodName>> = {
  "1h": "24h",
  "6h": "24h",
  "24h": "7d",
  "7d": "30d",
};

function fileAddress(query: Record<string, string | readonly string[]>) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    for (const one of typeof value === "string" ? [value] : value) {
      params.append(name, one);
    }
  }
  return `/v1/usage/model-calls/file?${params}`;
}

/** The pages under one figure each: what is shown, asked for on its own. */
function useCalls(search: ModelCallsSearch, all: boolean, detailed: boolean) {
  const { client } = useWerft();
  const { period = DEFAULT_PERIOD, view = "calls", sort = "recent" } = search;
  const picks = picksOf(search);
  const { range } = picks;
  const base = { scope: all ? ("all" as const) : ("me" as const), period };
  const limit = useMediaQuery(APP_NAV_BESIDE, true) ? PAGE : PHONE_PAGE;
  const key = (...parts: readonly unknown[]) =>
    scopedKey(client, "model-calls", ...parts);
  const read = { retry: false, staleTime: STALE_MS } as const;
  const shape = pastedAs(picks.text);
  const findQuery = { number: picks.text, limit };
  const find = useInfiniteQuery({
    ...read,
    queryKey: key("find", findQuery),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/usage/model-calls/find", {
          params: {
            query: {
              ...findQuery,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ) as Promise<ModelCallFindResponse>,
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: shape === "number" || shape === "short",
  });
  // A short one that no call has is looked for in the names instead.
  const pasted =
    shape !== "short" ? shape : find.data?.pages[0]?.found ? "number" : "words";
  const filters = filtersOf(picks, pasted === "words");
  const summary = (part: CallRange | undefined) => {
    const query = { ...base, ...filters, ...rangeQuery(part) };
    return {
      ...read,
      queryKey: key("summary", query),
      queryFn: () =>
        unwrap(
          client.GET("/v1/usage/model-calls/summary", { params: { query } }),
        ) as Promise<ModelCallSummaryResponse>,
      placeholderData: keepPreviousData,
    };
  };
  // The graph keeps the whole period while a part of it is picked, so its
  // part is read beside it.
  const whole = useQuery(summary(undefined));
  const part = useQuery({ ...summary(range), enabled: range !== undefined });
  const picked = { ...base, ...filters, ...rangeQuery(range) };
  const duration = useQuery({
    ...read,
    queryKey: key("duration", picked),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/model-calls/duration", {
          params: { query: picked },
        }),
      ) as Promise<ModelCallDurationResponse>,
    enabled: view === "speed" || detailed,
  });
  const stateQuery = { period, ...rangeQuery(range) };
  const connections = useQuery({
    ...read,
    queryKey: key("connections", stateQuery),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/model-calls/connections", {
          params: { query: stateQuery },
        }),
      ) as Promise<ModelCallConnectionsResponse>,
    placeholderData: keepPreviousData,
  });
  const { result: _, ...others } = filters;
  const busyQuery = { ...base, ...others };
  const busy = useQuery({
    ...read,
    queryKey: key("busy", busyQuery),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/model-calls/busy", {
          params: { query: busyQuery },
        }),
      ) as Promise<ModelCallBusyResponse>,
  });
  const listed = { ...picked, sort, limit };
  const list = useInfiniteQuery({
    ...read,
    queryKey: key("list", listed),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/usage/model-calls", {
          params: {
            query: { ...listed, ...(pageParam ? { cursor: pageParam } : {}) },
          },
        }),
      ) as Promise<ModelCallListResponse>,
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
    enabled: pasted === "words",
  });
  const detail = useQuery({
    ...read,
    queryKey: key("detail", search.call),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/model-calls/{id}", {
          params: { path: { id: search.call ?? "" } },
        }),
      ) as Promise<ModelCallDetailResponse>,
    enabled: search.call !== undefined,
  });
  return {
    period,
    view,
    sort,
    picks,
    pasted,
    /** What the text was looked for as a number, and is none of a call. */
    noNumber: shape === "short" && find.data?.pages[0]?.found === null,
    limit,
    query: picked,
    whole,
    /** The figures of what is listed. */
    shown: range === undefined ? whole : part,
    duration,
    connections,
    busy,
    list,
    find,
    detail,
  };
}

/** Every call to a model the reader may see: when, how it went and which. */
export function OperationsModelCallsScreen() {
  const { m, locale } = useCallsMessages();
  const navigate = useNavigate();
  const admin = useHasPermission(INSTALLATION_READ);
  const administered = useQuery({
    ...administeredAgentsQuery(useWerft().client),
    enabled: !admin,
  });
  const manages = (administered.data?.items.length ?? 0) > 0;
  // The router keeps the raw value of a key the validator left out.
  const search = modelCallsSearch(useSearch({ strict: false }));
  const scope = search.scope ?? (admin ? "installation" : "me");
  const [detailed, setDetailed] = useFiguresDetailed();
  const reads = useCalls(search, scope === "installation", detailed);
  const { period, picks, pasted, whole, shown, connections, busy } = reads;
  const { range } = picks;
  const roomy = useMediaQuery(APP_NAV_ROOMY, true);
  // Beside the list the filters are there until folded; over it, once asked.
  const [folded, setFolded] = useState(false);
  const [sheet, setSheet] = useState(false);

  const go = (next: Partial<ModelCallsSearch>, replace = true) =>
    void navigate({
      to: "/operations/model-calls",
      search: { ...search, ...next },
      replace,
      resetScroll: false,
    });
  const setPicks = (next: CallPicks) => go(searchOfPicks(next));
  const setPeriod = (next: ModelCallPeriodName) =>
    go({ period: next, from: undefined, to: undefined });
  const phone = useMediaQuery(PHONE_QUERY, false);
  const opened = useOpened("call");
  const open = (call: string) =>
    phone ? opened.show(call) : go({ call }, search.call !== undefined);
  const close = () => (phone ? opened.setOpen(false) : go({ call: undefined }));

  const answer = whole.data;
  const now = answer ? Date.parse(answer.refreshed_at) : Date.now();
  const recordedSince = answer?.recorded_since
    ? Date.parse(answer.recorded_since)
    : undefined;
  const bars = answer && barsOf(answer.buckets);
  // Another period's or filter's figures are not shown as this one's.
  const figures =
    shown.data && !shown.isPlaceholderData ? figuresOf(shown.data) : undefined;
  const filters = shown.data?.filters ?? answer?.filters;
  const count = (results: Readonly<Record<string, number | undefined>>) =>
    Object.values(results).reduce<number>((sum, one) => sum + (one ?? 0), 0);
  const total = figures && count(figures.results);

  const byNumber = pasted !== "words";
  const pages = byNumber ? reads.find : reads.list;
  const items: readonly ModelCall[] | undefined = (
    byNumber ? reads.find.data?.pages : reads.list.data?.pages
  )?.flatMap((page) => page.items);
  const found = reads.find.data?.pages[0]?.found;
  const at = items?.findIndex(({ id }) => id === search.call) ?? -1;
  const listTotal = byNumber ? undefined : total;

  // Enter opens the one call a number names, once it is found.
  const entered = useRef("");
  const only = pasted === "number" && items?.length === 1 ? items[0]?.id : null;
  const openOnly = () => {
    if (!only || entered.current !== picks.text) return;
    entered.current = "";
    open(only);
  };
  useEffect(openOnly);

  const failure = (error: Error, retry: () => unknown) => (
    <LoadFailure error={error} onRetry={() => void retry()} />
  );
  const empty = (
    title: string,
    action?: { words: string; go: () => void },
    description?: string,
  ) => (
    <EmptyState
      size="sm"
      title={title}
      description={description}
      action={
        action && (
          <Button type="button" variant="outline" size="sm" onClick={action.go}>
            {action.words}
          </Button>
        )
      }
    />
  );
  const clearNumber = {
    words: m.clearNumber,
    go: () => setPicks({ ...picks, text: "" }),
  };
  const sinceNote =
    answer && recordedSince !== undefined
      ? recordedSince > Date.parse(answer.period.since)
        ? m.since(whenWords(recordedSince, now, locale))
        : undefined
      : undefined;
  // Told in the empty list alone when nothing was found, else over the graph.
  const emptyGap =
    !byNumber &&
    !reads.noNumber &&
    items?.length === 0 &&
    reads.list.data?.pages[0]?.channels_unconfirmed;
  const instead = (): ReactNode => {
    if (pasted === "trace") return empty(m.notByTrace, clearNumber);
    if (pages.error) return failure(pages.error, pages.refetch);
    if (items === undefined || items.length > 0) return undefined;
    if (byNumber || reads.noNumber) {
      return empty(m.noneWithNumber, clearNumber, m.noneWithNumberNote);
    }
    // The period's count is of the text and the place alone where there is one.
    if (answer?.period_call_count !== 0 || picks.text || picks.place) {
      return empty(
        m.unmatched,
        { words: m.clear, go: () => setPicks(NO_PICKS) },
        emptyGap ? m.channelsUnconfirmed : undefined,
      );
    }
    const wider = WIDER[period];
    return empty(
      m.idle(m.periods[period]),
      wider && {
        words: m.seePeriod(m.periods[wider]),
        go: () => setPeriod(wider),
      },
      sinceNote,
    );
  };
  const notes = byNumber
    ? found
      ? [m.foundBy(m.numberOf[found])]
      : []
    : [
        ...(answer && total !== undefined && total < answer.period_call_count
          ? [m.ofAll(wholeNumber(answer.period_call_count))]
          : []),
        ...(sinceNote ? [sinceNote] : []),
      ];

  const facets = (
    <CallFacets
      filters={filters}
      connections={connections.data?.connections ?? []}
      picks={picks}
      onPicksChange={setPicks}
    />
  );
  const place = picks.place;
  const placeCall =
    place &&
    items?.find(({ session_id, conversation_id }) =>
      place.kind === "session"
        ? session_id === place.id
        : conversation_id === place.id,
    );
  const stale = "opacity-60 transition-opacity";
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {admin || manages || scope === "installation" ? (
          <SegmentedControl
            size="sm"
            aria-label={m.whose}
            value={scope}
            onValueChange={(value) => go({ scope: value as UsageSummaryScope })}
          >
            <SegmentedControlItem value="me">{m.mine}</SegmentedControlItem>
            <SegmentedControlItem value="installation">
              {admin ? m.everyone : m.managed}
            </SegmentedControlItem>
          </SegmentedControl>
        ) : null}
        <SegmentedControl
          size="sm"
          aria-label={m.period}
          value={period}
          onValueChange={(value) => setPeriod(value as ModelCallPeriodName)}
        >
          {PERIOD_NAMES.map((name) => (
            <SegmentedControlItem key={name} value={name}>
              {m.periods[name]}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        {answer ? (
          <span className="ml-auto whitespace-nowrap text-caption text-subtle-foreground max-md:ml-0 max-md:w-full">
            {m.asOf(`${dateWords(now, locale)} ${clock(now)}`)}
          </span>
        ) : null}
      </div>
      {answer?.channels_unconfirmed && !emptyGap ? (
        <p className="m-0 text-caption text-muted-foreground">
          {m.channelsUnconfirmed}
        </p>
      ) : null}
      <div
        aria-busy={whole.isFetching || undefined}
        className={cn(whole.isPlaceholderData && stale)}
      >
        <CallGraph
          view={reads.view}
          onViewChange={(view) => go({ view })}
          bars={bars}
          shown={figures}
          tookP50Ms={reads.duration.data?.p50_ms}
          spells={
            answer
              ? spellsOf(busy.data?.spells ?? [], {
                  from: Date.parse(answer.period.since),
                  to: Date.parse(answer.period.until),
                })
              : []
          }
          range={range}
          onRangeChange={(next) =>
            setPicks({
              ...picks,
              range: next && { from: next.from, to: next.to },
            })
          }
          recordedSince={recordedSince}
          periodCalls={answer?.period_call_count ?? 0}
          now={now}
          error={whole.error ? failure(whole.error, whole.refetch) : undefined}
          actions={
            total ? (
              <Button asChild variant="outline" size="sm">
                <FileLink
                  href={fileAddress({ ...reads.query, language: locale })}
                  download
                  title={m.csvOf(wholeNumber(total))}
                  className="text-foreground hover:no-underline"
                >
                  <Download aria-hidden="true" />
                  {m.csv}
                </FileLink>
              </Button>
            ) : null
          }
        />
      </div>
      <CallSummary
        shown={figures}
        tookP50Ms={
          // One that cannot be read leaves its place empty, as "—".
          reads.duration.error ? null : reads.duration.data?.p50_ms
        }
        detailed={detailed}
        onDetailedChange={setDetailed}
        results={shown.isPlaceholderData ? {} : (filters?.results ?? {})}
        onView={(view) => go({ view })}
        onFailed={
          quickOf(picks.result) === "failed"
            ? undefined
            : () => setPicks({ ...picks, result: QUICK_RESULTS.failed })
        }
        error={
          shown.error ? (
            whole.error ? (
              // Told of in the graph, which is the same read.
              <></>
            ) : (
              failure(shown.error, shown.refetch)
            )
          ) : undefined
        }
        connections={connections.data?.connections}
        connectionsError={
          connections.error
            ? failure(connections.error, connections.refetch)
            : undefined
        }
        picked={picks.connection}
        onPick={(connection) =>
          setPicks(toggled(picks, "connection", connection))
        }
        now={now}
      />
      <section aria-label={m.list} className={CALL_CARD}>
        <h2 className="m-0 mb-3 font-semibold text-control leading-5">
          {m.list}
        </h2>
        <CallTools
          picks={picks}
          onPicksChange={setPicks}
          chips={chipsOf(
            picks,
            filters,
            placeCall?.place_label ?? null,
            (part) => intervalWords(part.from, part.to, now, locale),
            m,
          )}
          filters={filters}
          sort={reads.sort}
          onSortChange={(sort) => go({ sort })}
          filtersOpen={roomy ? !folded : sheet}
          onFiltersToggle={() => (roomy ? setFolded(!folded) : setSheet(true))}
          byNumber={byNumber}
          onSearchEnter={(number) => {
            entered.current = number;
            openOnly();
          }}
        />
        <div
          className={cn(
            "grid min-w-0 grid-cols-[minmax(0,1fr)] items-start gap-x-6",
            roomy && !folded && "grid-cols-[--spacing(52)_minmax(0,1fr)]",
          )}
        >
          {roomy ? (
            folded ? null : (
              <aside
                aria-label={m.filter}
                inert={byNumber}
                className={cn(byNumber && "opacity-40")}
              >
                {facets}
              </aside>
            )
          ) : (
            <Sheet open={sheet} onOpenChange={setSheet}>
              <SheetContent title={m.filter} closeLabel={m.close}>
                {facets}
                <div data-window-foot className="sticky bottom-0 mt-4">
                  <Button
                    type="button"
                    className="w-full"
                    onClick={() => setSheet(false)}
                  >
                    {m.showCalls(
                      total === undefined ? "…" : wholeNumber(total),
                    )}
                  </Button>
                </div>
              </SheetContent>
            </Sheet>
          )}
          <div
            aria-busy={pages.isFetching || undefined}
            className={cn(
              "min-w-0",
              !byNumber && reads.list.isPlaceholderData && stale,
            )}
          >
            <CallList
              calls={items}
              total={listTotal}
              notes={notes}
              opened={search.call}
              onOpen={(call) => open(call.id)}
              hasMore={pages.hasNextPage}
              loadingMore={pages.isFetchingNextPage}
              onLoadMore={() => void pages.fetchNextPage()}
              moreCount={
                listTotal === undefined
                  ? reads.limit
                  : Math.max(
                      1,
                      Math.min(reads.limit, listTotal - (items?.length ?? 0)),
                    )
              }
              now={now}
              instead={instead()}
            />
          </div>
        </div>
      </section>
      <p className="m-0 flex items-center gap-1.5 text-caption text-subtle-foreground">
        <Lock aria-hidden="true" className="size-3.5 flex-none" />
        {m.foot}
      </p>
      <output className="sr-only">
        {listTotal === undefined ? "" : m.calls(wholeNumber(listTotal))}
      </output>
      <OpenCall
        reads={reads}
        admin={admin}
        scope={admin ? scope : "me"}
        call={search.call}
        place={
          at < 0 || items === undefined
            ? null
            : { nth: at + 1, total: listTotal ?? items.length }
        }
        above={items?.[at - 1]?.id}
        below={at < 0 ? undefined : items?.[at + 1]?.id}
        onOpen={open}
        onClose={close}
        onOnly={(call) =>
          go({
            ...searchOfPicks({
              ...NO_PICKS,
              place:
                call.session_id !== null
                  ? { kind: "session", id: call.session_id }
                  : call.conversation_id !== null
                    ? { kind: "conversation", id: call.conversation_id }
                    : undefined,
            }),
            // One found by its number may be from before the period.
            ...(answer &&
            Date.parse(call.ended_at) < Date.parse(answer.period.since)
              ? { period: "30d" }
              : {}),
            call: undefined,
          })
        }
      />
    </div>
  );
}

function OpenCall({
  reads: { detail },
  admin,
  scope,
  call,
  place,
  above,
  below,
  onOpen,
  onClose,
  onOnly,
}: {
  readonly reads: Pick<ReturnType<typeof useCalls>, "detail">;
  readonly admin: boolean;
  /** What the tool activity tab opens on. */
  readonly scope: UsageSummaryScope;
  readonly call: string | undefined;
  readonly place: { readonly nth: number; readonly total: number } | null;
  readonly above: string | undefined;
  readonly below: string | undefined;
  readonly onOpen: (id: string) => void;
  readonly onClose: () => void;
  readonly onOnly: (call: ModelCall) => void;
}) {
  const { m } = useCallsMessages();
  const { data, error, refetch } = detail;
  const agent = data?.call.agent_id;
  const none = error instanceof ApiError && error.status === 404;
  return (
    <CallDetail
      open={call !== undefined}
      onClose={onClose}
      detail={data}
      error={
        none ? (
          <EmptyState
            size="sm"
            title={m.noneWithNumber}
            description={m.noneWithNumberNote}
          />
        ) : error ? (
          <LoadFailure error={error} onRetry={() => void refetch()} />
        ) : undefined
      }
      place={place}
      above={above === undefined ? undefined : () => onOpen(above)}
      below={below === undefined ? undefined : () => onOpen(below)}
      onOpen={onOpen}
      onOnly={onOnly}
      link={`${window.location.origin}/operations/model-calls?call=${encodeURIComponent(call ?? "")}`}
      logLink={
        agent ? (
          <Link
            to="/agents/$id"
            params={{ id: agent }}
            search={{ tab: "conversations" }}
            className={cn(linkVariants(), "whitespace-nowrap text-control")}
          >
            {m.inLog}
          </Link>
        ) : undefined
      }
      toolLink={(name) => (
        <Link
          to="/operations/tools"
          search={{ scope, tool: name }}
          className={linkVariants()}
        >
          {name}
        </Link>
      )}
      connectionLink={
        admin ? (
          <Link
            to="/settings/workspace/model-connections"
            className={linkVariants()}
          >
            {m.checkConnection}
          </Link>
        ) : undefined
      }
    />
  );
}
