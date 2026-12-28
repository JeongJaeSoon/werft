import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type { CountSessionsResponse } from "@werft-ai/contracts";
import {
  pendingRequestsQuery,
  readOnceMore,
  waitingSessionsQuery,
} from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  SESSION_COUNT_MORE,
  viewerSessionCounts,
} from "@werft-ai/react/components";
import { cn, formatElapsed, StatValue, Text } from "@werft-ai/ui";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { scopedKey } from "../api/queries.ts";
import { useCan, useHasPermission } from "../auth/guard.tsx";
import { failedRead, LoadFailure } from "../components/load-failure.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { useInstallationLimits } from "./execution-now.tsx";
import { SEATS_ID } from "./operations-search.ts";

/**
 * The longest wait. It stays unknown unless one page holds every waiting
 * session and every list answered: a partial read would name the wrong
 * request. With `agentId`, that agent's alone.
 */
export function useWaits(agentId?: string) {
  const { client } = useWerft();
  const waiting = useQuery({
    ...waitingSessionsQuery(client),
    select: (page) =>
      agentId === undefined
        ? page
        : {
            ...page,
            items: page.items.filter((item) => item.agent?.id === agentId),
          },
  });
  // A failed refetch keeps the old page in data, so it must have succeeded.
  const complete = waiting.isSuccess && waiting.data.next_cursor === null;
  return useQueries({
    queries: (waiting.data?.items ?? []).map((session) =>
      pendingRequestsQuery(client, session.id),
    ),
    combine: (lists) => ({
      reads: [waiting, ...lists],
      oldest:
        complete && lists.every((list) => list.isSuccess)
          ? lists
              .flatMap((list) => list.data?.items ?? [])
              .map((request) => request.created_at)
              .sort()[0]
          : undefined,
    }),
  });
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
 * The sessions running, waiting and idle now, those in line for a slot, and
 * the slots in use. A figure of sessions leads to the list of those it counts,
 * for whoever may read it.
 */
export function NowFigures({ now }: { readonly now: number }) {
  const { t, locale } = useI18n();
  const operator = useHasPermission("usage.installation_read");
  const limits = useInstallationLimits(operator);
  const counts = useNowCounts(!operator);
  const lists = useCan("sessions:read");
  const listOf = (status: "running" | "needs_input" | "idle") =>
    lists ? <Link to="/sessions" search={{ status }} /> : undefined;
  const waits = useWaits();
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
  const slots = operator && !limits.isError ? limits.data : undefined;
  const line = slots?.usage.sessions_in_line;
  // A failed read says so, with a retry, rather than leaving an unknown figure
  // to pass for nothing waiting.
  const failed = [...(operator ? [limits] : []), counts, ...waits.reads].filter(
    failedRead,
  );
  return (
    <div className="@container min-w-0">
      <ul className="m-0 grid list-none grid-cols-2 gap-2 p-0 @3xl:grid-cols-[repeat(auto-fit,minmax(--spacing(40),1fr))] @3xl:gap-3">
        <Stat
          label={t("home.now.running")}
          value={figure(figures?.running)}
          note={undefined}
          link={listOf("running")}
        />
        <Stat
          label={t("home.now.waiting")}
          value={figure(figures?.needs_input)}
          note={
            waits.oldest ? (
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
          <>
            <Stat
              label={t("home.now.seats")}
              value={
                slots
                  ? `${slots.usage.execution_slots_used} / ${slots.limits.execution_slot_limit}`
                  : t("home.overview.unknown")
              }
              note={
                slots &&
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
            <Stat
              label={t("operations.now.inLine")}
              value={figure(line)}
              note={line === 0 ? t("operations.now.lineEmpty") : undefined}
              wrap={true}
              link={<Link to="/operations" hash={SEATS_ID} />}
            />
          </>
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
            "block min-w-0 rounded-card bg-card px-4 py-3 text-card-foreground shadow-card",
            link &&
              "no-underline transition-shadow hover:shadow-pop motion-reduce:transition-none",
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
