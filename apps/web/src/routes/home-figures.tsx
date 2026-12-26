import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type {
  CountSessionsResponse,
  ListSessionsResponse,
  UsageSeriesResponse,
} from "@werft-ai/contracts";
import { readOnceMore, waitingSessionsQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  AgentFace,
  CostLine,
  costWithUnknownPrice,
  OPERATIONS_MESSAGES,
  SESSION_COUNT_MORE,
  shortSessionId,
  viewerSessionCounts,
} from "@werft-ai/react/components";
import {
  Card,
  cn,
  formatElapsed,
  MoreLink,
  Section,
  Skeleton,
  StatValue,
  Text,
} from "@werft-ai/ui";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { scopedKey } from "../api/queries.ts";
import { useCan, useHasPermission } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { useInstallationLimits } from "./execution-now.tsx";
import { failedRead, useAgentCosts, useWaits } from "./home-todos.tsx";
import { SEATS_ID } from "./operations-search.ts";
import { usagePeriod, usageSummaryQuery } from "./usage.tsx";

const TOP_AGENTS = 4;

export function HomeNow({ now }: { readonly now: number }) {
  const { t } = useI18n();
  return (
    <Section className="min-w-0" title={t("home.now.title")}>
      <NowFigures now={now} />
    </Section>
  );
}

/**
 * The caller's session counts. `byAgent` reads them split by agent too, in one
 * answer, so whoever shows both shows figures that add up.
 */
export function useNowCounts(byAgent: boolean) {
  const { client } = useWerft();
  return useQuery({
    queryKey: scopedKey(client, "session-counts", { byAgent }),
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions/counts", {
          params: { query: byAgent ? { by: "agent" } : {} },
        }),
      ) as Promise<CountSessionsResponse>,
    refetchInterval: readOnceMore(30_000),
    retry: false,
  });
}

/**
 * The sessions running, waiting and idle now, and the slots in use. With
 * `line`, the sessions in line for a slot are a figure of their own. A figure
 * of sessions leads to the list of those it counts, for whoever may read it.
 */
export function NowFigures({
  now,
  line: apart = false,
}: {
  readonly now: number;
  readonly line?: boolean;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const operator = useHasPermission("usage.installation_read");
  const limits = useInstallationLimits(operator);
  const counts = useNowCounts(apart && !operator);
  const lists = useCan("sessions:read");
  const listOf = (status: "running" | "needs_input" | "idle") =>
    lists ? <Link to="/sessions" search={{ status }} /> : undefined;
  const running = useQuery({
    queryKey: scopedKey(client, "home-running"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions", {
          params: { query: { status: "running" } },
        }),
      ) as Promise<ListSessionsResponse>,
    refetchInterval: readOnceMore(30_000),
    retry: false,
  });
  const waits = useWaits(now);
  // The list `useWaits` starts from, read here for its failure.
  const waiting = useQuery(waitingSessionsQuery(client));
  const own =
    counts.data && !counts.isError
      ? viewerSessionCounts(counts.data.counts)
      : undefined;
  // Every owner's sessions for the installation's operator; for anyone else
  // the ones they may view. An older server sends the operator none, and the
  // figures are then said to be of what they may view. While that read is out
  // or failed, those would pass for all.
  const all = limits.isError ? undefined : limits.data?.usage.sessions;
  const olderServer = operator && !limits.isError && !!limits.data && !all;
  const figures = !operator || olderServer ? own : all;
  const figure = (n: number | null | undefined) =>
    n === undefined
      ? t("home.overview.unknown")
      : n === null
        ? SESSION_COUNT_MORE
        : n.toLocaleString("en-US");
  const first = running.isError ? undefined : running.data?.items[0];
  const slots = operator && !limits.isError ? limits.data : undefined;
  const line = slots?.usage.sessions_in_line;
  // A failed read says so, with a retry, rather than leaving an unknown figure
  // or a missing to-do to pass for nothing waiting.
  // `waits` starts with `waiting` itself, so it is not listed twice.
  const failed = [
    ...(operator ? [limits] : []),
    running,
    counts,
    waiting,
    ...waits.reads.slice(1),
  ].filter(failedRead);
  const lineNote =
    line === undefined
      ? undefined
      : line === 0
        ? t("home.now.seatsFree")
        : t("home.now.seatsLine", { count: line });
  return (
    <div className="@container min-w-0">
      <ul className="m-0 grid list-none grid-cols-2 gap-2 p-0 @3xl:grid-cols-[repeat(auto-fit,minmax(--spacing(40),1fr))] @3xl:gap-3">
        <Stat
          label={t("home.now.running")}
          value={figure(figures?.running)}
          note={
            first
              ? [first.agent?.name, first.title ?? shortSessionId(first.id)]
                  .filter(Boolean)
                  .join(" · ")
              : undefined
          }
          link={listOf("running")}
        />
        <Stat
          label={t("home.now.waiting")}
          value={figure(figures?.needs_input)}
          note={
            waits.known && waits.oldest ? (
              <span className="text-(color:--werft-tone-attention-fg)">
                {t("home.now.oldest", {
                  age: formatElapsed(waits.oldest, locale, now),
                })}
              </span>
            ) : undefined
          }
          link={listOf("needs_input")}
        />
        <Stat
          label={t("home.now.idle")}
          value={figure(figures?.idle)}
          note={t("home.now.idleNote")}
          wrap={true}
          link={listOf("idle")}
        />
        {operator ? (
          <Stat
            label={t("home.now.seats")}
            value={
              slots
                ? `${slots.usage.execution_slots_used} / ${slots.limits.execution_slot_limit}`
                : t("home.overview.unknown")
            }
            note={
              !apart
                ? lineNote
                : slots &&
                  t("operations.now.seatsLeft", {
                    count: Math.max(
                      0,
                      slots.limits.execution_slot_limit -
                        slots.usage.execution_slots_used,
                    ),
                  })
            }
            link={<Link to="/operations" hash={SEATS_ID} />}
          />
        ) : null}
        {operator && apart ? (
          <Stat
            label={t("operations.now.inLine")}
            value={figure(line)}
            note={line === 0 ? t("operations.now.lineEmpty") : undefined}
            wrap={true}
            link={<Link to="/operations" hash={SEATS_ID} />}
          />
        ) : null}
      </ul>
      {olderServer ? (
        <Text variant="meta" className="mt-2">
          {t("home.now.mineOnly")}
        </Text>
      ) : null}
      {failed[0] ? (
        <LoadFailure
          error={failed[0].error}
          onRetry={() => {
            for (const query of failed) void query.refetch();
          }}
        />
      ) : null}
    </div>
  );
}

function Stat({
  label,
  value,
  note,
  wrap = false,
  link,
}: {
  readonly label: string;
  readonly value: string;
  readonly note: ReactNode;
  /** A fixed sentence wraps; a session's title is cut. */
  readonly wrap?: boolean;
  /** The screen that lists what the figure counts; none for whoever may not read it. */
  readonly link:
    | ReactElement<{ className?: string; children?: ReactNode }>
    | undefined;
}) {
  return (
    // Two to a row, a last one alone takes the row.
    <li className="grid min-w-0 @max-3xl:last:odd:col-span-2">
      {cloneElement(
        link ?? <div />,
        {
          className: cn(
            "block min-w-0 rounded-[var(--werft-radius-card)] bg-surface-sunken p-3 text-foreground @3xl:p-4",
            link && "no-underline hover:bg-hover",
          ),
        },
        <Text key="label" variant="meta" className="block">
          {label}
        </Text>,
        <StatValue asChild key="value">
          <span className="mt-1 block">{value}</span>
        </StatValue>,
        <Text
          key="note"
          variant="meta"
          truncate={!wrap}
          className="mt-1 block min-h-4"
        >
          {note}
        </Text>,
      )}
    </li>
  );
}

/** The last 30 days' cost by day, and the agents that spent most of it. */
export function HomeCost() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const operator = useHasPermission("usage.installation_read");
  const scope = operator ? "installation" : "me";
  const title = t(operator ? "home.cost.title" : "home.cost.titleMine");
  const { since, until } = usagePeriod(30);
  const series = useQuery({
    queryKey: scopedKey(client, "home-usage-series", scope, since, until),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/series", {
          params: { query: { scope, since, until } },
        }),
      ) as Promise<UsageSeriesResponse>,
    retry: false,
  });
  const mine = useQuery({
    ...usageSummaryQuery(client, "me", since.slice(0, 10)),
    enabled: operator,
  });
  const agents = useAgentCosts();
  const messages = OPERATIONS_MESSAGES[locale];
  const usd = messages.format.usd;
  const buckets = series.data?.buckets ?? [];
  const sum = (pick: (bucket: (typeof buckets)[number]) => number) =>
    buckets.reduce((total, bucket) => total + pick(bucket), 0);
  const sessionCost = sum((b) => Number(b.cost_usd));
  const conversationCost = sum((b) => Number(b.conversation_cost_usd));
  const rows = (agents.data?.rows ?? [])
    .flatMap((row) =>
      row.key === null
        ? []
        : [
            {
              id: row.key,
              name: row.label ?? row.key,
              cost:
                Number(row.cost_usd ?? 0) +
                Number(row.conversation?.cost_usd ?? 0),
              sessions: row.session_count,
            },
          ],
    )
    .slice(0, TOP_AGENTS);
  const max = Math.max(0, ...rows.map((row) => row.cost));
  const sessionCount = sum((b) => b.session_count);
  return (
    <Section
      className="@container min-w-0"
      title={title}
      badge={<Text variant="meta">{t("home.cost.period")}</Text>}
      actions={
        <MoreLink asChild size="control" arrow>
          <Link to="/operations/usage">{t("home.cost.toUsage")}</Link>
        </MoreLink>
      }
    >
      <div className="grid grid-cols-1 gap-4 @3xl:grid-cols-3">
        <Card className="min-w-0 gap-3 p-4 @3xl:col-span-2">
          {series.isError ? (
            <LoadFailure
              error={series.error}
              onRetry={() => void series.refetch()}
            />
          ) : series.data ? (
            <>
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <StatValue asChild>
                  <p className="m-0">
                    {costWithUnknownPrice(
                      messages,
                      sessionCost + conversationCost,
                      series.data.unknown_price?.call_count ?? 0,
                    )}
                  </p>
                </StatValue>
                <Text as="span" variant="meta">
                  {`${messages.usageKpis.estimated} · ${messages.usageKpis.costSplit(
                    usd(sessionCost),
                    usd(conversationCost),
                  )}`}
                </Text>
              </div>
              <CostLine
                buckets={buckets}
                unit={series.data.bucket}
                label={title}
                usd={usd}
              />
            </>
          ) : (
            <Skeleton
              shape="block"
              height="calc(var(--spacing) * 48)"
              decorative
            />
          )}
        </Card>
        <Card className="min-w-0 gap-3 p-4">
          <Text className="font-medium">{t("home.cost.byAgent")}</Text>
          {agents.isError ? (
            <LoadFailure
              error={agents.error}
              onRetry={() => void agents.refetch()}
            />
          ) : (
            <ul
              aria-label={t("home.cost.byAgent")}
              className="m-0 grid list-none grid-cols-[minmax(0,max-content)_minmax(--spacing(10),1fr)_max-content_max-content] items-center gap-x-3 gap-y-2 p-0 max-md:gap-y-0"
            >
              {rows.map((row) => (
                <li key={row.id} className="contents">
                  <Link
                    to="/agents/$id"
                    params={{ id: row.id }}
                    className="flex min-w-0 items-center gap-2 text-foreground no-underline hover:underline max-md:min-h-11"
                  >
                    <AgentFace agent={{ id: row.id, name: row.name }} />
                    <span className="truncate">{row.name}</span>
                  </Link>
                  <span
                    aria-hidden="true"
                    className="block h-1.5 rounded-full bg-surface-sunken"
                  >
                    <span
                      className={cn("block h-full rounded-full bg-chart-mark")}
                      style={{
                        width: max === 0 ? 0 : `${(row.cost / max) * 100}%`,
                      }}
                    />
                  </span>
                  <span className="text-right tabular-nums">
                    {usd(row.cost)}
                  </span>
                  <Text
                    as="span"
                    variant="meta"
                    className="text-right tabular-nums"
                  >
                    {row.sessions.toLocaleString("en-US")}
                  </Text>
                </li>
              ))}
            </ul>
          )}
          {series.data ? (
            <Text variant="meta">
              {mine.data && !mine.isError
                ? t("home.cost.noteMine", {
                    count: messages.format.count(sessionCount),
                    mine: usd(Number(mine.data.cost_usd ?? 0)),
                  })
                : t("home.cost.note", {
                    count: messages.format.count(sessionCount),
                  })}
            </Text>
          ) : null}
        </Card>
      </div>
    </Section>
  );
}
