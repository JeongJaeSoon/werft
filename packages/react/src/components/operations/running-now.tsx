import type { InstallationLimitsResponse } from "@werft-ai/contracts";
import type {
  ExecutionQueueAgent,
  ExecutionQueueFlow,
  SeatSession,
} from "@werft-ai/contracts/execution-queue";
import {
  Avatar,
  avatarInitials,
  KeyValueList,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import { useWerft } from "../../provider.tsx";
import { shortSessionId } from "../session/session-overview.tsx";
import { SessionStatusLabel } from "../session/session-status-label.tsx";
import { COST_CARDS_MESSAGES } from "./cost-cards-messages.ts";
import { OPERATIONS_MESSAGES } from "./messages.ts";
import { Rows, Value } from "./placeholders.tsx";
import { lastMinutes, SEAT_SPAN_MINUTES } from "./queue-history.tsx";
import type { QueueHistorySpan } from "./queue-history-messages.ts";
import { RUNNING_NOW_MESSAGES } from "./running-now-messages.ts";
import { UsageCard } from "./usage-card.tsx";
import { UsageMeter } from "./usage-meter.tsx";

export interface QueueLineCardProps {
  /** `GET /v1/execution-queue`; undefined while it is read. */
  readonly flow: ExecutionQueueFlow | undefined;
  /** `GET /v1/limits`; undefined while it is read, null when it could not be. */
  readonly limits: InstallationLimitsResponse | null | undefined;
  /** The span the seats chart shows: the longest line is of the same one. */
  readonly span: QueueHistorySpan;
  /** The host's link to the settings that say what gets a seat first. */
  readonly rulesLink?: ((label: string) => ReactNode) | undefined;
}

/** The line for a seat: how long it is, was, and took. */
export function QueueLineCard({
  flow,
  limits,
  span,
  rulesLink,
}: QueueLineCardProps): JSX.Element {
  const { locale } = useWerft();
  const messages = RUNNING_NOW_MESSAGES[locale].line;
  const { format } = OPERATIONS_MESSAGES[locale];
  const inLine = limits?.usage.sessions_in_line;
  const basis = limits?.limits.execution_seats_basis;
  const longest = () => {
    if (!flow?.history) return messages.unrecorded;
    const { from, minute_sec, sessions_in_line } = lastMinutes(
      flow.history,
      SEAT_SPAN_MINUTES[span],
    );
    const known = sessions_in_line.filter((value) => value !== null);
    if (known.length === 0) return messages.unrecorded;
    const peak = Math.max(...known);
    if (peak === 0) return messages.none;
    const at =
      Date.parse(from) + sessions_in_line.indexOf(peak) * minute_sec * 1000;
    return messages.longestAt(
      format.count(peak),
      format.clock(new Date(at).toISOString()),
    );
  };
  const wait = flow?.claim_wait_p95_ms ?? null;
  const ended = flow?.ended_turns ?? null;
  const shown = (loading: boolean, value: string) => (
    <Value loading={loading}>{value}</Value>
  );
  return (
    <UsageCard card="line" title={messages.title}>
      <div className="flex flex-col gap-3 px-4">
        <KeyValueList
          items={[
            // An api from before the figure answers without it.
            ...(limits !== undefined && inLine === undefined
              ? []
              : [
                  {
                    label: messages.now,
                    value: shown(
                      inLine === undefined,
                      inLine === 0
                        ? messages.none
                        : messages.count(format.count(inLine ?? 0)),
                    ),
                  },
                ]),
            {
              label: messages.longest,
              value: shown(flow === undefined, longest()),
            },
            {
              label: messages.wait,
              value: shown(
                flow === undefined,
                wait === null
                  ? messages.noneStarted
                  : messages.startedWithin(format.elapsed(wait)),
              ),
            },
            {
              label: messages.ended,
              value: shown(
                flow === undefined,
                ended === null
                  ? messages.none
                  : messages.count(format.count(ended)),
              ),
            },
            ...(limits !== undefined && basis === undefined
              ? []
              : [
                  {
                    label: messages.basis,
                    value: shown(
                      basis === undefined,
                      basis ? messages.basisOf[basis] : "",
                    ),
                  },
                ]),
          ]}
        />
        <Text as="p" variant="meta" className="m-0">
          {messages.note}
        </Text>
        {rulesLink?.(messages.rules)}
      </div>
    </UsageCard>
  );
}

export interface SeatSessionsCardProps {
  /** `GET /v1/execution-queue` `seat_sessions`; undefined while it is read. */
  readonly sessions: readonly SeatSession[] | undefined;
  /** When `sessions` was read: how long each has held its seat is up to it. */
  readonly readAt: string | undefined;
}

/** The sessions holding a seat now that the viewer may read. */
export function SeatSessionsCard({
  sessions,
  readAt,
}: SeatSessionsCardProps): JSX.Element {
  const { locale, renderLink } = useWerft();
  const messages = RUNNING_NOW_MESSAGES[locale].seats;
  const { format, sessionCounts } = OPERATIONS_MESSAGES[locale];
  const held = (since: string) =>
    format.elapsed(
      Math.max(0, Date.parse(readAt ?? since) - Date.parse(since)),
    );
  return (
    <UsageCard
      card="seatSessions"
      title={messages.title}
      // Always here: words that came and went would tell of a hidden session.
      note={messages.note}
    >
      <TableContainer label={messages.title}>
        <Table compact stackOnPhone aria-busy={sessions === undefined}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{messages.session}</TableHead>
              <TableHead scope="col">{messages.agent}</TableHead>
              <TableHead scope="col">{messages.startedBy}</TableHead>
              <TableHead scope="col" variant="numeric">
                {messages.heldFor}
              </TableHead>
              <TableHead scope="col" variant="nowrap">
                {messages.status}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <Rows items={sessions} columns={5} empty={messages.empty}>
              {(session) => {
                const agent = session.agent?.name ?? messages.noAgent;
                const status = sessionCounts.status(session.status);
                const time = held(session.held_since);
                return (
                  <TableRow key={session.session_id}>
                    <TableCell summary={`${status} · ${agent} · ${time}`}>
                      {renderLink({
                        to: "session",
                        id: session.session_id,
                        className:
                          "text-foreground no-underline hover:underline",
                        children:
                          session.title ?? shortSessionId(session.session_id),
                      })}
                    </TableCell>
                    <TableCell>{agent}</TableCell>
                    <TableCell>
                      {session.created_by?.display_name ?? messages.byAgent}
                    </TableCell>
                    <TableCell variant="numeric">{time}</TableCell>
                    <TableCell variant="nowrap">
                      <SessionStatusLabel
                        status={session.status}
                        label={status}
                        appearance="dot"
                      />
                    </TableCell>
                  </TableRow>
                );
              }}
            </Rows>
          </TableBody>
        </Table>
      </TableContainer>
    </UsageCard>
  );
}

export interface StorageCardProps {
  /** `GET /v1/limits`; undefined while it is read. */
  readonly limits: InstallationLimitsResponse | undefined;
}

/** The input messages stored against their limit, and the outputs kept. */
export function StorageCard({ limits }: StorageCardProps): JSX.Element {
  const { locale } = useWerft();
  const messages = RUNNING_NOW_MESSAGES[locale].storage;
  const { format } = OPERATIONS_MESSAGES[locale];
  const used = limits?.usage.storage.used_bytes;
  const most = limits?.limits.storage_limit_bytes;
  const outputs = limits?.usage.outputs;
  const loading = limits === undefined;
  return (
    <UsageCard card="storage" title={messages.title}>
      <div className="flex flex-col gap-3 px-4">
        <div className="grid grid-cols-[max-content_minmax(--spacing(15),1fr)_max-content] items-center gap-3 text-control">
          <span>{messages.input}</span>
          <UsageMeter
            value={used}
            max={most ?? 1}
            label={messages.inputMeter}
          />
          <span className="text-muted-foreground tabular-nums">
            <Value loading={loading}>
              {`${format.bytes(used ?? 0)} / ${format.bytes(most ?? 0)}`}
            </Value>
          </span>
        </div>
        <KeyValueList
          items={[
            {
              label: messages.outputs,
              value: (
                <Value loading={loading}>
                  {outputs?.complete === false
                    ? messages.atLeast(format.bytes(outputs.used_bytes))
                    : format.bytes(outputs?.used_bytes ?? 0)}
                </Value>
              ),
            },
          ]}
        />
      </div>
    </UsageCard>
  );
}

/** An agent's row of either answer; only the queue's says what is in line. */
type AgentNow = Pick<ExecutionQueueAgent, "sessions"> &
  Partial<Pick<ExecutionQueueAgent, "seat_line" | "model_line">> & {
    readonly agent: { readonly id: string; readonly name: string } | null;
    /** One row for every agent the viewer may not see. */
    readonly agent_hidden?: boolean;
  };

export interface AgentsNowCardProps {
  /**
   * `agents` of `GET /v1/execution-queue`, or of `GET /v1/sessions/counts`
   * for a viewer's own; undefined while it is read.
   */
  readonly agents: readonly AgentNow[] | undefined;
  /** False leaves the lines out, which `/v1/sessions/counts` does not tell. */
  readonly lines?: boolean;
  /**
   * False for an api from before the counts: it lists the waiting agents
   * alone, so none listed does not say that none works.
   */
  readonly counted: boolean;
  /** The host's link to an agent's page with its name as the text. */
  readonly agentLink: (
    id: string,
    link: { readonly className: string; readonly children: ReactNode },
  ) => ReactNode;
}

/**
 * Each agent's sessions now, and what of it waits in a line: sessions for a
 * seat, model calls for the model's provider.
 */
export function AgentsNowCard({
  agents,
  lines: showsLines = true,
  counted,
  agentLink,
}: AgentsNowCardProps): JSX.Element {
  const { locale } = useWerft();
  const messages = RUNNING_NOW_MESSAGES[locale].agents;
  const { hiddenAgent } = COST_CARDS_MESSAGES[locale].topSessions;
  const { format } = OPERATIONS_MESSAGES[locale];
  const waits = ({ seat_line = null, model_line = null }: AgentNow) =>
    (
      [
        ["seat", seat_line, messages.seatLine],
        ["model", model_line, messages.modelLine],
      ] as const
    ).flatMap(([line, wait, words]) =>
      wait === null
        ? []
        : [
            {
              line,
              count: format.count(wait.waiting),
              words: words(format.elapsed(wait.oldest_wait_sec * 1000)),
            },
          ],
    );
  return (
    <UsageCard
      card="agentsNow"
      title={messages.title}
      note={counted ? messages.note : undefined}
    >
      <TableContainer label={messages.title}>
        <Table compact stackOnPhone aria-busy={agents === undefined}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{messages.agent}</TableHead>
              <TableHead scope="col" variant="numeric">
                {messages.running}
              </TableHead>
              <TableHead scope="col" variant="numeric">
                {messages.waiting}
              </TableHead>
              <TableHead scope="col" variant="numeric">
                {messages.idle}
              </TableHead>
              {showsLines ? (
                <TableHead scope="col" ratio={1} className="text-right">
                  {messages.inLine}
                </TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            <Rows
              items={agents}
              columns={showsLines ? 5 : 4}
              empty={counted ? messages.empty : messages.emptyLine}
            >
              {(row) => {
                const { agent, sessions, agent_hidden: hidden = false } = row;
                const lines = waits(row);
                const count = (value: number | undefined) =>
                  value === undefined ? messages.unknown : format.count(value);
                return (
                  <TableRow key={agent?.id ?? (hidden ? "hidden" : "")}>
                    <TableCell
                      summary={[
                        `${messages.running} ${count(sessions?.running)}`,
                        `${messages.waiting} ${count(sessions?.needs_input)}`,
                        `${messages.idle} ${count(sessions?.idle)}`,
                        ...lines.map((wait) => `${wait.count} ${wait.words}`),
                      ].join(" · ")}
                    >
                      {agent === null ? (
                        <span className="text-muted-foreground">
                          {hidden ? hiddenAgent : messages.noAgent}
                        </span>
                      ) : (
                        <span className="flex min-w-0 items-center gap-2">
                          <Avatar
                            shape="square"
                            tone={1}
                            initials={avatarInitials(agent.name)}
                            className="rounded-[var(--werft-radius-sm)]"
                          />
                          {agentLink(agent.id, {
                            className:
                              "truncate text-foreground no-underline hover:underline",
                            children: agent.name,
                          })}
                        </span>
                      )}
                    </TableCell>
                    <TableCell variant="numeric">
                      {count(sessions?.running)}
                    </TableCell>
                    <TableCell variant="numeric">
                      {count(sessions?.needs_input)}
                    </TableCell>
                    <TableCell variant="numeric">
                      {count(sessions?.idle)}
                    </TableCell>
                    {showsLines ? (
                      <TableCell className="text-right tabular-nums">
                        {lines.length === 0
                          ? "0"
                          : lines.map((wait) => (
                              <span key={wait.line} className="block">
                                {wait.count}{" "}
                                <Text as="span" variant="meta">
                                  {wait.words}
                                </Text>
                              </span>
                            ))}
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              }}
            </Rows>
          </TableBody>
        </Table>
      </TableContainer>
    </UsageCard>
  );
}
