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
  statusDot,
} from "@werft-ai/react/components";
import {
  Button,
  EmptyState,
  formatRelativeTime,
  formatTimestamp,
  Link,
  NativeSelect,
  NativeSelectOption,
  Section,
  Skeleton,
  StatusDot,
  Text,
} from "@werft-ai/ui";
import { useEffect, useRef, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";

const DAY_MS = 86_400_000;
export const FIRST_VISIT_DAYS = 7;
const PAGE_LIMIT = 50;
const VIEW = { params: { path: { view: "home" as const } } };

type Shape = {
  readonly state:
    | "queued"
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
      return { state: "queued", label: "home.timeline.started" };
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

type Lane = {
  readonly key: string;
  readonly name: string | null;
  readonly items: TimelineItem[];
};

function lanesOf(items: readonly TimelineItem[]): Lane[] {
  const lanes = new Map<string, Lane>();
  for (const item of items) {
    const key = item.agent?.id ?? "";
    const lane = lanes.get(key) ?? {
      key,
      name: item.agent?.name ?? null,
      items: [],
    };
    lane.items.push(item);
    lanes.set(key, lane);
  }
  return [...lanes.values()];
}

/**
 * What changed since the reader last opened home, one line per agent and the
 * events under it. The window stays as it opened: the mark moves once the
 * first unfiltered read is in, and a later read must not drop what is on screen.
 */
export function HomeTimeline() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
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
    const from = Date.parse(since);
    const span = Math.max(Date.parse(asOf) - from, 1);
    const left = (at: string) =>
      `${Math.min(100, Math.max(0, ((Date.parse(at) - from) / span) * 100))}%`;
    return (
      <>
        <ul
          aria-label={t("home.timeline.lanes")}
          className="m-0 grid list-none gap-3 p-0"
        >
          {lanesOf(items).map((lane) => (
            <li
              key={lane.key}
              className="grid min-w-0 gap-1 md:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_18rem] md:items-center md:gap-3"
            >
              <Text className="truncate font-medium">
                {lane.name ?? t("home.timeline.noAgent")}
              </Text>
              <span
                aria-hidden="true"
                className="block h-4 rounded-full bg-surface-sunken px-2"
              >
                <span className="relative block size-full">
                  {lane.items.map((item) => (
                    <StatusDot
                      key={`${item.kind}:${item.id}`}
                      status={statusDot("turn", shapeOf(item).state)}
                      className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
                      style={{ left: left(item.at) }}
                    />
                  ))}
                </span>
              </span>
              <Text variant="meta">{summary(lane.items)}</Text>
            </li>
          ))}
        </ul>
        <ul
          aria-label={t("home.timeline.events")}
          className="m-0 grid list-none divide-y divide-border p-0"
        >
          {items.map((item) => (
            <li
              key={`${item.kind}:${item.id}`}
              className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-2"
            >
              <time
                dateTime={item.at}
                title={formatTimestamp(item.at, locale)}
                className="text-muted-foreground text-control"
              >
                {formatRelativeTime(item.at, locale)}
              </time>
              <StatusLabel
                axis="turn"
                state={shapeOf(item).state}
                label={t(shapeOf(item).label)}
                axisLabel={t("home.timeline.events")}
                appearance="dot"
              />
              <Text className="min-w-0 truncate">
                {item.agent?.name ?? t("home.timeline.noAgent")}
              </Text>
              {item.session_id ? (
                <Link asChild variant="table">
                  <RouterLink
                    to="/sessions/$id"
                    params={{ id: item.session_id }}
                  >
                    {t("home.timeline.toSession", {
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
              ) : null}
            </li>
          ))}
        </ul>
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

  function summary(laneItems: readonly TimelineItem[]): string {
    const count = (test: (item: TimelineItem) => boolean) =>
      laneItems.filter(test).length;
    const parts = [
      [
        "home.timeline.countStarted",
        count((item) => item.kind === "session_started"),
      ],
      ["home.timeline.countFailed", count((item) => item.outcome === "failed")],
      [
        "home.timeline.countRequested",
        count((item) => item.kind === "input_requested"),
      ],
      [
        "home.timeline.countReplied",
        count((item) => item.kind === "conversation_replied"),
      ],
    ] as const;
    return parts
      .filter(([, n]) => n > 0)
      .map(([key, n]) => t(key, { count: n }))
      .join(" · ");
  }

  return (
    <Section
      className="@container min-w-0"
      title={t(first ? "home.timeline.titleFirst" : "home.timeline.title")}
      description={
        !mark.isSuccess
          ? undefined
          : mark.data === null
            ? t("home.timeline.basisFirst")
            : t("home.timeline.basis", {
                time: formatTimestamp(mark.data, locale),
              })
      }
    >
      <div className="grid min-w-0 gap-4">
        <div className="flex flex-wrap gap-2">
          <Filter
            label={t("home.timeline.agent")}
            value={agentId}
            onChange={setAgentId}
            options={[
              ["", t("home.timeline.agentAll")],
              ...agentsSeen.current.entries(),
            ]}
          />
          <Filter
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

function Filter({
  label,
  value,
  onChange,
  options,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly (readonly [string, string])[];
}) {
  return (
    <div className="min-w-35 max-w-85 *:w-full max-md:min-w-0 max-md:flex-[1_1_140px]">
      <NativeSelect
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map(([option, text]) => (
          <NativeSelectOption key={option} value={option}>
            {text}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}
