import {
  type CountSessionsResponse,
  SESSION_COUNT_EXACT_UP_TO,
  type SessionStatus,
} from "@werft-ai/contracts";
import { Card, Section, Skeleton, StatusDot } from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import { statusDot } from "../status/vocabulary.ts";
import type { SessionCountsMessages } from "./messages.ts";
import { SlotUse, type SlotUseFigures } from "./slot-use.tsx";
import { useOperationsMessages } from "./use-messages.ts";

// The order the counts read in; each dot comes from the status vocabulary.
const STATUSES: readonly SessionStatus[] = [
  "queued",
  "running",
  "needs_input",
  "idle",
  "failed",
  "stopped",
];

// Three across below 640px with rules between, six across above it.
const CELL =
  "flex flex-col gap-1 border-b border-r px-4 py-3 text-inherit no-underline hover:bg-hover [&:nth-child(3n)]:border-r-0 [&:nth-last-child(-n+3)]:border-b-0 sm:border-b-0 sm:[&:nth-child(3n)]:border-r sm:last:border-r-0";

/** A count past SESSION_COUNT_EXACT_UP_TO, written the same in every language. */
export const SESSION_COUNT_MORE = `${SESSION_COUNT_EXACT_UP_TO.toLocaleString("en-US")}+`;

/**
 * A viewer's count of a status that piles up (GET /v1/sessions/counts stops
 * those one past SESSION_COUNT_EXACT_UP_TO) as it is shown.
 */
export function piledCountText(count: number): number | string {
  return count > SESSION_COUNT_EXACT_UP_TO ? SESSION_COUNT_MORE : count;
}

/** GET /v1/sessions/counts `counts` for SessionCounts: null past what it counts. */
export function viewerSessionCounts(
  counts: CountSessionsResponse["counts"],
): Record<SessionStatus, number | null> {
  const piled = (count: number) =>
    count > SESSION_COUNT_EXACT_UP_TO ? null : count;
  return {
    queued: counts.queued,
    running: counts.running,
    needs_input: counts.needs_input,
    idle: piled(counts.idle),
    failed: piled(counts.failed),
    stopped: piled(counts.stopped),
  };
}

export interface SessionCountsProps {
  /**
   * Each status's count, null for more than SESSION_COUNT_EXACT_UP_TO
   * (shown "1,000+"): GET /v1/limits `usage.sessions`, or
   * viewerSessionCounts of GET /v1/sessions/counts. Undefined while it is
   * first read.
   */
  readonly counts: Readonly<Record<SessionStatus, number | null>> | undefined;
  /**
   * GET /v1/limits `usage.execution_slots_used` and
   * `limits.execution_slot_limit`, for the installation operator only.
   * Without it there is no slot line; `null` keeps the line while it is
   * first read. `line` is `usage.sessions_in_line` and
   * `usage.sessions_waiting_after_slot_return`, which an older server lacks.
   */
  readonly slots?: SlotUseFigures | null | undefined;
  /** The session list filtered to one status, as the host's link. */
  readonly statusLink: (
    status: SessionStatus,
    link: { readonly className: string; readonly children: ReactNode },
  ) => ReactNode;
  /** An ApiErrorState in place of the counts when they cannot be read. */
  readonly error?: ReactNode;
  /** The counts are every owner's (GET /v1/limits), not the viewer's. */
  readonly installation?: boolean | undefined;
  readonly messages?: Partial<SessionCountsMessages> | undefined;
}

/**
 * "Now": how many sessions are in each status, each a link to that slice of
 * the session list, and the installation's slot use. The counts are the
 * viewer's or, with `installation`, everyone's, whatever the page's scope
 * choice.
 */
export function SessionCounts({
  counts,
  slots,
  statusLink,
  error,
  installation = false,
  messages: override,
}: SessionCountsProps): JSX.Element {
  const { messages, format } = useOperationsMessages("sessionCounts", override);
  return (
    <Section
      data-slot="session-counts"
      title={installation ? messages.installationTitle : messages.title}
      description={
        installation ? messages.installationDescription : messages.description
      }
    >
      {error ?? (
        <Card flush>
          <div className="grid grid-cols-3 sm:grid-cols-6">
            {STATUSES.map((status) => (
              <SessionCount
                key={status}
                count={counts?.[status]}
                format={format.count}
                link={(children) =>
                  statusLink(status, { className: CELL, children })
                }
              >
                <StatusDot status={statusDot("session", status)} />
                {messages.status(status)}
              </SessionCount>
            ))}
          </div>
          {slots === undefined ? null : (
            <SlotUse slots={slots} className="border-t" messages={override} />
          )}
          {/*
           * One message for every placeholder above, which are hidden. A
           * screen that announces its own loading passes `loading: ""`.
           */}
          {messages.loading ? (
            <output className="sr-only">
              {counts === undefined || slots === null ? messages.loading : ""}
            </output>
          ) : null}
        </Card>
      )}
    </Section>
  );
}

function SessionCount({
  count,
  format,
  link,
  children,
}: {
  readonly count: number | null | undefined;
  readonly format: (n: number) => string;
  readonly link: (children: ReactNode) => ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return link(
    <>
      <span className="flex items-center gap-2 text-muted-foreground">
        {children}
      </span>
      {count === undefined ? (
        <span aria-hidden="true" className="block">
          <Skeleton className="my-1.5 h-5 w-8" decorative />
        </span>
      ) : (
        <span className="font-semibold text-number tabular-nums">
          {count === null ? SESSION_COUNT_MORE : format(count)}
        </span>
      )}
    </>,
  );
}
