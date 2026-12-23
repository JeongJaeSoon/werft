import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  TimelineItem,
  TimelineOutcome,
  TimelineResponse,
  ViewMarkResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  StatusLabel,
  shortSessionId,
  useMinute,
} from "@werft-ai/react/components";
import {
  Button,
  EmptyState,
  formatRelativeTime,
  formatTimestamp,
  ItemCount,
  Link,
  Section,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { useEffect, useRef, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { AgentTile } from "../components/agent-avatar.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { SelectFilter } from "../components/select-filter.tsx";
import { type Locale, type MessageKey, useI18n } from "../i18n/i18n.tsx";

const DAY_MS = 86_400_000;
export const FIRST_VISIT_DAYS = 7;
const PAGE_LIMIT = 50;
const VIEW = { params: { path: { view: "home" as const } } };

type Shape = {
  readonly state:
    | "running"
    | "needs_input"
    | "completed"
    | "failed"
    | "interrupted"
    | "outcome_unknown";
  readonly label: MessageKey;
};

const ENDED: Record<TimelineOutcome, Shape> = {
  succeeded: { state: "completed", label: "home.timeline.succeeded" },
  failed: { state: "failed", label: "home.timeline.failed" },
  stopped: { state: "interrupted", label: "home.timeline.stopped" },
};

function shapeOf(item: TimelineItem): Shape {
  switch (item.kind) {
    case "session_started":
      return { state: "running", label: "home.timeline.started" };
    case "input_requested":
      return {
        state: "needs_input",
        label:
          item.request_kind === "question"
            ? "home.timeline.question"
            : "home.timeline.permission",
      };
    case "conversation_replied":
      return { state: "completed", label: "home.timeline.replied" };
    case "turn_ended":
      return item.outcome === null
        ? { state: "outcome_unknown", label: "home.timeline.ended" }
        : ENDED[item.outcome];
  }
}

// An api from before view marks answers 404: that reader is new here too.
async function seenAt(client: ApiClient): Promise<string | null> {
  try {
    const mark = (await unwrap(
      client.GET("/v1/auth/me/view-marks/{view}", VIEW),
    )) as ViewMarkResponse;
    return mark.seen_at;
  } catch (error) {
    if (isApiError(error, "NOT_FOUND")) return null;
    throw error;
  }
}

function monthDay(at: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    month: "long",
    day: "numeric",
  }).format(at);
}

function monthDayClock(at: Date, locale: Locale): string {
  return `${monthDay(at, locale)} ${clock(at, locale)}`;
}

function clock(at: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
}

/** How long ago today, yesterday's clock time, or the day before that. */
function eventTime(
  at: string,
  now: number,
  locale: Locale,
  yesterday: (time: string) => string,
): string {
  const date = new Date(at);
  const day = new Date(now);
  if (date.toDateString() === day.toDateString())
    return formatRelativeTime(at, locale, now);
  day.setDate(day.getDate() - 1);
  return date.toDateString() === day.toDateString()
    ? yesterday(clock(date, locale))
    : monthDay(date, locale);
}

/**
 * What changed since the reader last opened home. The window stays as it
 * opened: the mark moves once the first unfiltered read is in, and a later
 * read must not drop what is on screen.
 */
export function HomeTimeline() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const now = useMinute(true);
  const [opened] = useState(() => Date.now());
  const [agentId, setAgentId] = useState("");
  const [outcome, setOutcome] = useState<TimelineOutcome | "">("");
  const agentsSeen = useRef(new Map<string, string>());
  const marked = useRef(false);

  const mark = useQuery({
    queryKey: scopedKey(client, "view-mark", "home"),
    queryFn: () => seenAt(client),
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const since = mark.isSuccess
    ? (mark.data ?? new Date(opened - FIRST_VISIT_DAYS * DAY_MS).toISOString())
    : undefined;
  const filters = {
    ...(agentId ? { agent_id: agentId } : {}),
    ...(outcome ? { outcome } : {}),
  };
  const timeline = useInfiniteQuery({
    queryKey: scopedKey(client, "home-timeline", { since, ...filters }),
    enabled: since !== undefined,
    initialPageParam: null as { until: string; cursor: string } | null,
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/timeline", {
          params: {
            query: {
              since: since ?? "",
              limit: PAGE_LIMIT,
              ...filters,
              ...pageParam,
            },
          },
        }),
      ) as Promise<TimelineResponse>,
    getNextPageParam: (last, pages) =>
      last.next_cursor === null || pages[0] === undefined
        ? null
        : { until: pages[0].as_of, cursor: last.next_cursor },
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const asOf = timeline.data?.pages[0]?.as_of;
  const unfiltered = !agentId && !outcome;

  useEffect(() => {
    // A filtered read leaves events out, and the mark would skip them for good.
    if (asOf === undefined || !unfiltered || marked.current) return;
    marked.current = true;
    // A mark that fails leaves the same window for the next visit.
    client
      .PUT("/v1/auth/me/view-marks/{view}", {
        ...VIEW,
        body: { seen_at: asOf },
      })
      .catch(() => undefined);
  }, [client, asOf, unfiltered]);

  if (
    isApiError(mark.error, "FORBIDDEN") ||
    isApiError(timeline.error, "FORBIDDEN") ||
    isApiError(timeline.error, "NOT_FOUND")
  )
    return null;

  const first = mark.isSuccess && mark.data === null;
  const items = timeline.data?.pages.flatMap((page) => page.items) ?? [];
  for (const item of items)
    if (item.agent) agentsSeen.current.set(item.agent.id, item.agent.name);

  const place = (item: TimelineItem) =>
    item.session_id ? (
      <Link asChild variant="table">
        <RouterLink to="/sessions/$id" params={{ id: item.session_id }}>
          {item.session_title ??
            t("home.timeline.toSession", {
              id: shortSessionId(item.session_id),
            })}
        </RouterLink>
      </Link>
    ) : item.agent ? (
      <Link asChild variant="table">
        <RouterLink
          to="/agents/$id"
          params={{ id: item.agent.id }}
          search={{ tab: "conversations" }}
        >
          {t("home.timeline.toConversations")}
        </RouterLink>
      </Link>
    ) : null;

  const body = () => {
    if (mark.error)
      return (
        <LoadFailure error={mark.error} onRetry={() => void mark.refetch()} />
      );
    if (timeline.error)
      return (
        <LoadFailure
          error={timeline.error}
          onRetry={() => void timeline.refetch()}
        />
      );
    if (since === undefined || asOf === undefined)
      return (
        <div className="grid gap-2">
          <Skeleton decorative height="1.5rem" />
          <Skeleton decorative height="1.5rem" />
        </div>
      );
    if (items.length === 0)
      return (
        <EmptyState
          framed
          size="sm"
          title={t(first ? "home.timeline.emptyFirst" : "home.timeline.empty")}
        />
      );
    return (
      <>
        <TableContainer label={t("home.timeline.events")}>
          <Table aria-label={t("home.timeline.events")}>
            <TableHeader className="max-md:sr-only">
              <TableRow>
                <TableHead scope="col" ratio={0.6} className="max-md:hidden">
                  {t("home.timeline.when")}
                </TableHead>
                <TableHead scope="col" ratio={1}>
                  {t("home.timeline.event")}
                </TableHead>
                <TableHead scope="col" ratio={1} className="max-md:hidden">
                  {t("home.timeline.agent")}
                </TableHead>
                <TableHead scope="col" ratio={3} className="max-md:hidden">
                  {t("home.timeline.where")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => {
                const when = (
                  <time
                    dateTime={item.at}
                    title={formatTimestamp(item.at, locale)}
                  >
                    {eventTime(item.at, now, locale, (time) =>
                      t("home.timeline.yesterday", { time }),
                    )}
                  </time>
                );
                const agent = item.agent?.name ?? t("home.timeline.noAgent");
                return (
                  <TableRow key={`${item.kind}:${item.id}`}>
                    <TableCell className="max-md:hidden">
                      <Text as="span" variant="meta">
                        {when}
                      </Text>
                    </TableCell>
                    <TableCell className="max-md:whitespace-normal max-md:py-2">
                      <StatusLabel
                        axis="turn"
                        state={shapeOf(item).state}
                        label={t(shapeOf(item).label)}
                        axisLabel={t("home.timeline.events")}
                        appearance="dot"
                      />
                      {/* A phone has this column alone. */}
                      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 md:hidden">
                        <Text as="span" variant="meta">
                          {when}
                        </Text>
                        <span aria-hidden="true">·</span>
                        <Text as="span" variant="meta">
                          {agent}
                        </Text>
                        <span aria-hidden="true">·</span>
                        {place(item)}
                      </div>
                    </TableCell>
                    <TableCell className="max-md:hidden">
                      <span className="flex min-w-0 items-center gap-2">
                        {item.agent ? (
                          <AgentTile name={item.agent.name} />
                        ) : null}
                        <span className="truncate">{agent}</span>
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-normal wrap-anywhere max-md:hidden">
                      {place(item)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
        {timeline.hasNextPage ? (
          <Button
            variant="outline"
            className="justify-self-start"
            disabled={timeline.isFetchingNextPage}
            onClick={() => void timeline.fetchNextPage()}
          >
            {t("home.timeline.more")}
          </Button>
        ) : null}
      </>
    );
  };

  return (
    <Section
      className="@container min-w-0"
      title={t(first ? "home.timeline.titleFirst" : "home.timeline.title")}
      badge={
        <ItemCount
          countLabel={undefined}
          count={
            items.length === 0
              ? undefined
              : timeline.hasNextPage
                ? `${items.length}+`
                : items.length
          }
        />
      }
      description={
        !mark.isSuccess
          ? undefined
          : mark.data === null
            ? t("home.timeline.basisFirst")
            : t("home.timeline.basis", {
                time: monthDayClock(new Date(mark.data), locale),
              })
      }
    >
      <div className="grid min-w-0 gap-4">
        <div className="flex flex-wrap gap-2">
          <SelectFilter
            label={t("home.timeline.agent")}
            value={agentId}
            onChange={setAgentId}
            options={[
              ["", t("home.timeline.agentAll")],
              ...agentsSeen.current.entries(),
            ]}
          />
          <SelectFilter
            label={t("home.timeline.outcome")}
            value={outcome}
            onChange={(value) => setOutcome(value as TimelineOutcome | "")}
            options={[
              ["", t("home.timeline.outcomeAll")],
              ["succeeded", t("home.timeline.outcomeSucceeded")],
              ["failed", t("home.timeline.outcomeFailed")],
              ["stopped", t("home.timeline.outcomeStopped")],
            ]}
          />
        </div>
        {body()}
      </div>
    </Section>
  );
}
