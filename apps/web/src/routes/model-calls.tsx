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
import { scopedKey } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  barsOf,
  CALL_CARD,
  CallChips,
  CallConnections,
  CallDetail,
  CallFacets,
  CallFiguresRow,
  CallGraph,
  CallList,
  type CallPicks,
  type CallRange,
  CallTools,
  chipsOf,
  clock,
  dateWords,
  figuresOf,
  intervalWords,
  NO_PICKS,
  PHONE_PERIOD,
  pastedAs,
  QUICK_RESULTS,
  quickOf,
  spellsOf,
  toggled,
  UsageFilterRow,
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
  Input,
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
import { useAgentsAllowing } from "../components/assigned-agents.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { reasonCode } from "../components/refusal.ts";
import { UsageClock } from "../components/usage-clock.tsx";
import { useOpened } from "../components/window-steps.tsx";
import { INSTALLATION_READ } from "./execution-now.tsx";
import {
  DEFAULT_PERIOD,
  dayAround,
  dayOfRange,
  dayRange,
  dayText,
  filtersOf,
  type ModelCallsSearch,
  modelCallsSearch,
  PERIOD_NAMES,
  picksOf,
  rangeQuery,
  searchOfCall,
  searchOfPicks,
  searchOfPlace,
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

type FindMore = { cursor?: string; from?: string; to?: string };
/** `day`: the one its calls were looked for in. */
type Found = ModelCallFindResponse & { day?: string };

const NO_RANGE = { from: undefined, to: undefined };

/** Old calls are counted a day at a time, and an address asked for more. */
const isOverADay = (error: Error) =>
  error instanceof ApiError && reasonCode(error) === "moved_calls_over_a_day";

/** The day whose calls the server's file storage lost, when it says so. */
const lostDay = (error: Error) =>
  error instanceof ApiError && reasonCode(error) === "archived_calls_lost"
    ? (error.details as { day: string }).day
    : undefined;

function fileAddress(query: Record<string, string | readonly string[]>) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    for (const one of typeof value === "string" ? [value] : value) {
      params.append(name, one);
    }
  }
  return `/v1/usage/model-calls/file?${params}`;
}

/**
 * The pages under one figure each: what is shown, asked for on its own. A read
 * that is shown no more, as of a text typed on, is called off: a month of one
 * is long.
 */
function useCalls(search: ModelCallsSearch, all: boolean) {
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
  const day = dayAround(range);
  const find = useInfiniteQuery({
    ...read,
    queryKey: key("find", findQuery, day?.from),
    queryFn: async ({ pageParam, signal }): Promise<Found> => {
      const ask = (more: FindMore) =>
        unwrap(
          client.GET("/v1/usage/model-calls/find", {
            params: { query: { ...findQuery, ...more } },
            signal,
          }),
        ) as Promise<ModelCallFindResponse>;
      const told = await ask(pageParam);
      // Of any time first. What was moved and is not found so is of a day.
      return day !== undefined &&
        told.moved_through !== undefined &&
        dayText(day.from) <= told.moved_through
        ? { ...(await ask(rangeQuery(day))), day: dayText(day.from) }
        : told;
    },
    initialPageParam: {} as FindMore,
    getNextPageParam: (last, [first]): FindMore | undefined =>
      last.next_cursor === null
        ? undefined
        : {
            cursor: last.next_cursor,
            ...(first?.day !== undefined && rangeQuery(day)),
          },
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
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        unwrap(
          client.GET("/v1/usage/model-calls/summary", {
            params: { query },
            signal,
          }),
        ) as Promise<ModelCallSummaryResponse>,
      placeholderData: keepPreviousData,
    };
  };
  // The graph keeps the whole period while a part of it is picked, so its
  // part is read beside it.
  const whole = useQuery(summary(undefined));
  const part = useQuery({ ...summary(range), enabled: range !== undefined });
  // A part from before the period is drawn in its own day.
  const before =
    range && whole.data && range.to <= Date.parse(whole.data.period.since)
      ? (day ?? range)
      : undefined;
  const old = useQuery({ ...summary(before), enabled: before !== undefined });
  const picked = { ...base, ...filters, ...rangeQuery(range) };
  const duration = useQuery({
    ...read,
    queryKey: key("duration", picked),
    queryFn: ({ signal }) =>
      unwrap(
        client.GET("/v1/usage/model-calls/duration", {
          params: { query: picked },
          signal,
        }),
      ) as Promise<ModelCallDurationResponse>,
    enabled: view === "speed",
  });
  const stateQuery = { period, ...rangeQuery(range) };
  const connections = useQuery({
    ...read,
    queryKey: key("connections", stateQuery),
    queryFn: ({ signal }) =>
      unwrap(
        client.GET("/v1/usage/model-calls/connections", {
          params: { query: stateQuery },
          signal,
        }),
      ) as Promise<ModelCallConnectionsResponse>,
  });
  const { result: _, ...others } = filters;
  const busyQuery = { ...base, ...others };
  const busy = useQuery({
    ...read,
    queryKey: key("busy", busyQuery),
    queryFn: ({ signal }) =>
      unwrap(
        client.GET("/v1/usage/model-calls/busy", {
          params: { query: busyQuery },
          signal,
        }),
      ) as Promise<ModelCallBusyResponse>,
  });
  const listed = { ...picked, sort, limit };
  const list = useInfiniteQuery({
    ...read,
    queryKey: key("list", listed),
    queryFn: ({ pageParam, signal }) =>
      unwrap(
        client.GET("/v1/usage/model-calls", {
          params: {
            query: { ...listed, ...(pageParam ? { cursor: pageParam } : {}) },
          },
          signal,
        }),
      ) as Promise<ModelCallListResponse>,
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
    enabled: pasted === "words",
  });
  const detail = useQuery({
    ...read,
    queryKey: key("detail", search.call, search.on),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/model-calls/{id}", {
          params: {
            path: { id: search.call ?? "" },
            query: rangeQuery(dayRange(search.on)),
          },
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
    before,
    whole: before ? old : whole,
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
  const { any: manages } = useAgentsAllowing("usage.agent_read");
  // The router keeps the raw value of a key the validator left out.
  const search = modelCallsSearch(useSearch({ strict: false }));
  const scope = search.scope ?? (admin ? "installation" : "me");
  const reads = useCalls(search, scope === "installation");
  const { period, picks, pasted, whole, before, shown, connections, busy } =
    reads;
  const { range } = picks;
  const roomy = useMediaQuery(APP_NAV_ROOMY, true);
  // Beside the list the filters are there until folded; over it, once asked.
  const [isFolded, setFolded] = useState(false);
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
    go({ period: next, ...NO_RANGE });
  const phone = useMediaQuery(PHONE_QUERY, false);
  const opened = useOpened("call");
  const open = (call: ModelCall) => {
    const { call: id, on } = searchOfCall(call);
    if (phone) opened.show(id, { on });
    else go({ call: id, on }, search.call !== undefined);
  };
  const close = () =>
    phone ? opened.setOpen(false) : go({ call: undefined, on: undefined });

  const answer = whole.data;
  const now = answer ? Date.parse(answer.refreshed_at) : Date.now();
  const recordedSince = answer?.recorded_since
    ? Date.parse(answer.recorded_since)
    : undefined;
  const bars = answer && barsOf(answer);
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
  const answered = reads.find.data?.pages[0];
  const found = answered?.found;
  // A page may have none of the calls and another after it: that is read too.
  const { hasNextPage, isFetching, fetchNextPage, error: pagesError } = pages;
  const isLooking = items?.length === 0 && hasNextPage && !pagesError;
  useEffect(() => {
    if (isLooking && !isFetching) void fetchNextPage();
  }, [isLooking, isFetching, fetchNextPage]);
  const at = items?.findIndex(({ id }) => id === search.call) ?? -1;
  const listTotal = byNumber ? undefined : total;

  // Enter opens the one call a number names, once it is found.
  const entered = useRef("");
  const only = pasted === "number" && items?.length === 1 ? items[0] : null;
  const openOnly = () => {
    if (!only || entered.current !== picks.text) return;
    entered.current = "";
    open(only);
  };
  useEffect(openOnly);

  const overADay = shown.error && isOverADay(shown.error) && shown.error;
  const folded = isFolded || Boolean(overADay);
  const failure = (error: Error, retry: () => unknown) => {
    if (isOverADay(error)) return <EmptyState size="sm" title={m.oneDayOnly} />;
    const lost = lostDay(error);
    return lost === undefined ? (
      <LoadFailure error={error} onRetry={() => void retry()} />
    ) : (
      <EmptyState size="sm" title={m.dayLost(lost)} />
    );
  };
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
    if (items === undefined || items.length > 0 || isLooking) return undefined;
    if (byNumber || reads.noNumber) {
      const through = answered?.moved_through;
      const needsDay =
        through && m.numberNeedsDay(dateWords(Date.parse(through), locale));
      return empty(
        m.noneWithNumber,
        clearNumber,
        [m.noneWithNumberNote, needsDay].filter(Boolean).join(" "),
      );
    }
    // The period's count is of the text and the place alone where there is one.
    if (answer?.period_call_count !== 0 || picks.text || picks.place) {
      return empty(
        m.unmatched,
        { words: m.clear, go: () => setPicks(NO_PICKS) },
        emptyGap ? m.channelsUnconfirmed : undefined,
      );
    }
    if (before) return empty(m.nonePeriod, undefined, sinceNote);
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
      ? [
          answered.day === undefined
            ? m.foundBy(m.numberOf[found])
            : m.foundOn(
                dateWords(Date.parse(answered.day), locale),
                m.numberOf[found],
              ),
        ]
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
    <div className="flex min-w-0 flex-col gap-4 *:data-[slot=usage-filters]:mb-0">
      <UsageFilterRow
        scope={
          admin || manages || scope === "installation" ? (
            <SegmentedControl
              aria-label={m.whose}
              value={scope}
              onValueChange={(value) =>
                go({ scope: value as UsageSummaryScope })
              }
            >
              <SegmentedControlItem value="me">{m.mine}</SegmentedControlItem>
              <SegmentedControlItem value="installation">
                {admin ? m.everyone : m.managed}
              </SegmentedControlItem>
            </SegmentedControl>
          ) : null
        }
        period={
          <SegmentedControl
            aria-label={m.period}
            value={before ? "" : period}
            onValueChange={(value) => setPeriod(value as ModelCallPeriodName)}
            className={PHONE_PERIOD}
          >
            {PERIOD_NAMES.map((name) => (
              <SegmentedControlItem key={name} value={name}>
                {m.periods[name]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        }
      >
        <DayField
          label={m.oneDay}
          day={dayOfRange(before ?? range) ?? ""}
          first={
            recordedSince === undefined ? undefined : dayText(recordedSince)
          }
          last={dayText(now)}
          onDay={(day) =>
            go({ period: "30d", ...NO_RANGE, ...rangeQuery(dayRange(day)) })
          }
        />
        {/* In the room beside these, where a pick pushes nothing down. */}
        <CallChips
          chips={chipsOf(
            picks,
            filters,
            placeCall?.place_label ?? null,
            (part) => intervalWords(part.from, part.to, now, locale),
            m,
          )}
          onPicksChange={setPicks}
        />
      </UsageFilterRow>
      {answer ? (
        <UsageClock>
          {m.asOf(`${dateWords(now, locale)} ${clock(now)}`)}
        </UsageClock>
      ) : null}
      {/* Where the graph is the same read, it tells of the failure. */}
      {overADay || (shown.error && whole.error) ? null : (
        <CallFiguresRow
          shown={figures}
          results={shown.isPlaceholderData ? {} : (filters?.results ?? {})}
          onFailed={
            quickOf(picks.result) === "failed"
              ? undefined
              : () => setPicks({ ...picks, result: QUICK_RESULTS.failed })
          }
          error={shown.error && failure(shown.error, shown.refetch)}
        />
      )}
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
          range={dayOfRange(before) && dayOfRange(range) ? undefined : range}
          onRangeChange={(next) =>
            setPicks({
              ...picks,
              range: next ? { from: next.from, to: next.to } : before,
            })
          }
          recordedSince={recordedSince}
          periodCalls={answer?.period_call_count ?? 0}
          now={now}
          error={whole.error ? failure(whole.error, whole.refetch) : undefined}
        />
      </div>
      {overADay ? (
        // Told of in the graph too, where that is the same read.
        !whole.error && failure(overADay, shown.refetch)
      ) : (
        <CallConnections
          connections={connections.data?.connections}
          error={
            connections.error && failure(connections.error, connections.refetch)
          }
          picked={picks.connection}
          onPick={(connection) =>
            setPicks(toggled(picks, "connection", connection))
          }
          now={now}
        />
      )}
      <section aria-label={m.list} className={CALL_CARD}>
        <div className="mb-3 flex min-h-8 items-center justify-between gap-3 max-md:min-h-9">
          <h2 className="m-0 font-semibold text-control leading-5">{m.list}</h2>
          {total ? (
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
          ) : null}
        </div>
        <CallTools
          picks={picks}
          onPicksChange={setPicks}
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
            "grid min-w-0 grid-cols-[minmax(0,1fr)] items-start gap-x-(--werft-column-gap)",
            roomy &&
              !folded &&
              "grid-cols-[var(--werft-layout-toc-width)_minmax(0,1fr)]",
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
              calls={isLooking ? undefined : items}
              total={listTotal}
              notes={notes}
              opened={search.call}
              onOpen={open}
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
      <p className="m-0 flex items-center gap-2 text-caption text-subtle-foreground">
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
        search={search}
        place={
          at < 0 || items === undefined
            ? null
            : { nth: at + 1, total: listTotal ?? items.length }
        }
        above={items?.[at - 1]}
        below={at < 0 ? undefined : items?.[at + 1]}
        onOpen={open}
        onClose={close}
        onOnly={(call) =>
          go({
            // One found by its number may be from before the period.
            ...(answer &&
            Date.parse(call.ended_at) < Date.parse(answer.period.since)
              ? { period: "30d" }
              : {}),
            ...searchOfPlace(call, now),
            call: undefined,
            on: undefined,
          })
        }
      />
    </div>
  );
}

/** A day (YYYY-MM-DD) to look at alone, or "" for none. */
function DayField({
  label,
  day,
  first,
  last,
  onDay,
}: {
  readonly label: string;
  readonly day: string;
  readonly first: string | undefined;
  readonly last: string;
  readonly onDay: (day: string) => void;
}) {
  const [typed, setTyped] = useState(day);
  const [told, setTold] = useState(day);
  // Set or taken back by the address, from outside.
  if (told !== day) {
    setTold(day);
    setTyped(day);
  }
  return (
    <Input
      type="date"
      aria-label={label}
      title={label}
      value={typed}
      min={first}
      max={last}
      className="w-auto px-2 max-md:grow"
      onChange={({ currentTarget: { value } }) => {
        setTyped(value);
        // A year is typed a figure at a time: 0002 comes before 2026.
        const isDay = value >= (first ?? "") && value <= last;
        if ((isDay || value === "") && value !== day) onDay(value);
      }}
    />
  );
}

function OpenCall({
  reads: { detail },
  admin,
  scope,
  search: { call, on },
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
  readonly search: Pick<ModelCallsSearch, "call" | "on">;
  readonly place: { readonly nth: number; readonly total: number } | null;
  readonly above: ModelCall | undefined;
  readonly below: ModelCall | undefined;
  readonly onOpen: (call: ModelCall) => void;
  readonly onClose: () => void;
  readonly onOnly: (call: ModelCall) => void;
}) {
  const { m } = useCallsMessages();
  const { data, error, refetch } = detail;
  const agent = data?.call.agent_id;
  const none = error instanceof ApiError && error.status === 404;
  const lost = error ? lostDay(error) : undefined;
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
        ) : lost ? (
          <EmptyState size="sm" title={m.dayLost(lost)} />
        ) : error ? (
          <LoadFailure error={error} onRetry={() => void refetch()} />
        ) : undefined
      }
      place={place}
      above={above === undefined ? undefined : () => onOpen(above)}
      below={below === undefined ? undefined : () => onOpen(below)}
      onOpen={onOpen}
      onOnly={onOnly}
      link={`${window.location.origin}/operations/model-calls?${new URLSearchParams({ call: call ?? "", ...(on && { on }) })}`}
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
