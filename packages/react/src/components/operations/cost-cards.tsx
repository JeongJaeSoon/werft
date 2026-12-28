import type {
  MemberLimitsResponse,
  UsageSeatTimeResponse,
  UsageSessionsResponse,
  UsageSummaryResponse,
} from "@werft-ai/contracts";
import {
  ItemCount,
  KeyValueList,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
} from "@werft-ai/ui";
import type { JSX, ReactElement, ReactNode } from "react";

import type { Locale } from "../../messages/index.ts";
import { useWerft } from "../../provider.tsx";
import { shortSessionId } from "../session/session-overview.tsx";
import { COST_CARDS_MESSAGES } from "./cost-cards-messages.ts";
import { OPERATIONS_MESSAGES } from "./messages.ts";
import { PersonName } from "./person-name.tsx";
import { Rows, Value } from "./placeholders.tsx";
import { RUNNING_NOW_MESSAGES } from "./running-now-messages.ts";
import { UsageCard } from "./usage-card.tsx";

/** Model names under the count of $0 calls; the rest are counted. */
const ZEROED_MODELS_SHOWN = 3;

function Finding({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <li className="flex flex-col gap-1 border-border border-t px-4 py-3 first:border-t-0 first:pt-1">
      <span className="font-medium text-control">{title}</span>
      {children}
    </li>
  );
}

export interface CostReviewCardProps {
  /** `GET /v1/usage/summary`; undefined while it is read. */
  readonly summary: UsageSummaryResponse | undefined;
  /** The host's link to where a model gets its price. */
  readonly modelsLink: (children: ReactNode) => ReactElement;
  /** In place of the lines when they could not be read. */
  readonly error?: ReactNode | undefined;
}

/**
 * What the period's cost leaves out: calls on models without a price, and
 * calls on models an admin set to cost nothing.
 */
export function CostReviewCard({
  summary,
  modelsLink,
  error,
}: CostReviewCardProps): JSX.Element {
  const { locale } = useWerft();
  const messages = COST_CARDS_MESSAGES[locale].review;
  const { format } = OPERATIONS_MESSAGES[locale];
  const unpriced = summary?.unknown_price.call_count ?? 0;
  // An older server answers without it.
  const zeroed = summary?.admin_zeroed;
  const zeroedCalls = zeroed?.call_count ?? 0;
  const found = Number(unpriced > 0) + Number(zeroedCalls > 0);
  const rest = (zeroed?.models.length ?? 0) - ZEROED_MODELS_SHOWN;
  return (
    <UsageCard
      card="review"
      title={messages.title}
      aside={
        found > 0 ? (
          <ItemCount
            count={found}
            countLabel={messages.found(found)}
            tone="attention"
          />
        ) : null
      }
    >
      {error ? (
        <div className="px-4">{error}</div>
      ) : found === 0 ? (
        <p className="m-0 px-4 text-control text-muted-foreground">
          <Value loading={summary === undefined} width="60%">
            {messages.none}
          </Value>
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {unpriced > 0 ? (
            <Finding title={messages.unpriced(format.count(unpriced))}>
              <Text as="span" variant="meta">
                {messages.unpricedNote} {modelsLink(messages.models)}
              </Text>
            </Finding>
          ) : null}
          {zeroed && zeroedCalls > 0 ? (
            <Finding title={messages.zeroed(format.count(zeroedCalls))}>
              <Text as="span" variant="meta">
                {messages.zeroedNote(format.tokens(zeroed.token_count))}{" "}
                {modelsLink(messages.models)}
              </Text>
              <Text as="span" variant="meta" className="wrap-anywhere">
                {[
                  ...zeroed.models
                    .slice(0, ZEROED_MODELS_SHOWN)
                    .map((row) =>
                      messages.modelCalls(
                        row.model,
                        format.count(row.call_count),
                      ),
                    ),
                  ...(rest > 0 ? [messages.moreModels(rest)] : []),
                ].join(" · ")}
              </Text>
            </Finding>
          ) : null}
        </ul>
      )}
    </UsageCard>
  );
}

/** A session's cost so far; nothing counted of an incomplete one is no $0. */
function sessionCost(
  locale: Locale,
  { cost_usd, cost_complete }: UsageSessionsResponse["sessions"][number],
): string {
  const { format, unknownPrice } = OPERATIONS_MESSAGES[locale];
  const usd = format.usd(cost_usd);
  if (cost_complete) return usd;
  return Number(cost_usd) > 0
    ? COST_CARDS_MESSAGES[locale].topSessions.atLeast(usd)
    : unknownPrice.noAmount;
}

export interface CostliestSessionsCardProps {
  /** `GET /v1/usage/sessions` `sessions`; undefined while it is read. */
  readonly sessions: UsageSessionsResponse["sessions"] | undefined;
  /** In place of the table when it could not be read. */
  readonly error?: ReactNode | undefined;
}

/** The period's sessions that cost the most, of those the viewer may read. */
export function CostliestSessionsCard({
  sessions,
  error,
}: CostliestSessionsCardProps): JSX.Element {
  const { locale, renderLink } = useWerft();
  const messages = COST_CARDS_MESSAGES[locale].topSessions;
  const words = RUNNING_NOW_MESSAGES[locale].seats;
  const { format } = OPERATIONS_MESSAGES[locale];
  // Said only beside a cost it explains.
  const missing = sessions?.some((session) => !session.cost_complete);
  return (
    <UsageCard
      card="topSessions"
      title={messages.title}
      note={missing ? messages.note : undefined}
    >
      {error ? (
        <div className="px-4">{error}</div>
      ) : (
        <TableContainer label={messages.title}>
          <Table
            compact
            stackOnPhone
            aria-busy={sessions === undefined || undefined}
          >
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{words.session}</TableHead>
                <TableHead scope="col">{words.agent}</TableHead>
                <TableHead scope="col">{words.startedBy}</TableHead>
                <TableHead scope="col" variant="numeric">
                  {messages.cost}
                </TableHead>
                <TableHead scope="col" variant="numeric">
                  {messages.tokens}
                </TableHead>
                <TableHead scope="col" variant="numeric">
                  {messages.runTime}
                </TableHead>
                <TableHead scope="col" variant="nowrap">
                  {messages.startedAt}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <Rows items={sessions} columns={7} empty={messages.empty}>
                {(session) => {
                  const agent =
                    session.agent?.name ??
                    (session.agent_hidden
                      ? messages.hiddenAgent
                      : words.noAgent);
                  const cost = sessionCost(locale, session);
                  const runTime = format.elapsed(session.run_seconds * 1000);
                  const person = session.created_by;
                  const startedAt = (
                    <TableTime
                      value={session.created_at}
                      locale={locale}
                      dateAlone
                    />
                  );
                  return (
                    <TableRow key={session.session_id}>
                      <TableCell
                        summary={
                          <>
                            {[agent, cost, runTime].join(" · ")} · {startedAt}
                          </>
                        }
                      >
                        {renderLink({
                          to: "session",
                          id: session.session_id,
                          className: "text-link no-underline hover:underline",
                          children:
                            session.title ?? shortSessionId(session.session_id),
                        })}
                      </TableCell>
                      <TableCell
                        className={
                          session.agent ? undefined : "text-subtle-foreground"
                        }
                      >
                        {agent}
                      </TableCell>
                      <TableCell>
                        {person ? (
                          <PersonName person={person} />
                        ) : (
                          words.byAgent
                        )}
                      </TableCell>
                      <TableCell variant="numeric">{cost}</TableCell>
                      <TableCell variant="numeric">
                        {format.tokens(session.token_count)}
                      </TableCell>
                      <TableCell variant="numeric">{runTime}</TableCell>
                      <TableCell variant="nowrap">{startedAt}</TableCell>
                    </TableRow>
                  );
                }}
              </Rows>
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </UsageCard>
  );
}

/** Of the card's sessions, how many the cost's details repeat. */
const COSTLIEST_IN_DETAILS = 4;

/** The first of the same sessions, in the lines a side panel has room for. */
export function CostliestSessionsList({
  sessions,
  error,
}: CostliestSessionsCardProps): JSX.Element {
  const { locale, renderLink } = useWerft();
  const messages = COST_CARDS_MESSAGES[locale].topSessions;
  const words = RUNNING_NOW_MESSAGES[locale].seats;
  const { format } = OPERATIONS_MESSAGES[locale];
  if (error) return <>{error}</>;
  if (sessions?.length === 0)
    return <p className="m-0 text-muted-foreground">{messages.empty}</p>;
  return (
    <ul
      aria-busy={sessions === undefined || undefined}
      className="m-0 flex list-none flex-col p-0"
    >
      {sessions?.slice(0, COSTLIEST_IN_DETAILS).map((session) => {
        return (
          <li
            key={session.session_id}
            className="relative grid grid-cols-[minmax(0,1fr)_max-content] gap-x-3 gap-y-0.5 border-border border-t py-3 first:border-t-0 first:pt-0"
          >
            {renderLink({
              to: "session",
              id: session.session_id,
              // Pressed over the whole row: a line of text is no thumb's size.
              className:
                "truncate font-medium text-control text-link no-underline after:absolute after:inset-0 hover:underline",
              children: session.title ?? shortSessionId(session.session_id),
            })}
            <span className="text-right text-control tabular-nums">
              {sessionCost(locale, session)}
            </span>
            <Text as="span" variant="meta" className="min-w-0 truncate">
              {session.agent?.name ??
                (session.agent_hidden ? messages.hiddenAgent : words.noAgent)}
              {" · "}
              {session.created_by?.display_name ?? words.byAgent}
            </Text>
            <Text as="span" variant="meta" className="text-right tabular-nums">
              {format.elapsed(session.run_seconds * 1000)}
            </Text>
          </li>
        );
      })}
    </ul>
  );
}

export interface SessionLimitsCardProps {
  /** `GET /v1/limits?scope=me` `limits`; undefined while it is read. */
  readonly limits: MemberLimitsResponse["limits"] | undefined;
  /** In place of the values when they could not be read. */
  readonly error?: ReactNode | undefined;
}

/** The most cost and tokens one session of the reader's may use. */
export function SessionLimitsCard({
  limits,
  error,
}: SessionLimitsCardProps): JSX.Element {
  const { locale } = useWerft();
  const messages = COST_CARDS_MESSAGES[locale].sessionLimits;
  const { format } = OPERATIONS_MESSAGES[locale];
  const tokens = limits?.session_token_limit ?? null;
  const value = (text: string) => (
    <Value loading={limits === undefined}>{text}</Value>
  );
  return (
    <UsageCard card="sessionLimits" title={messages.title}>
      <div className="flex flex-col gap-3 px-4">
        {error ?? (
          <KeyValueList
            items={[
              {
                label: messages.cost,
                value: value(format.usd(limits?.session_cost_limit_usd ?? 0)),
              },
              {
                label: messages.tokens,
                value: value(
                  tokens === null ? messages.none : format.count(tokens),
                ),
              },
            ]}
          />
        )}
        <Text as="p" variant="meta" className="m-0">
          {messages.note}
        </Text>
      </div>
    </UsageCard>
  );
}

type SeatTimeRow = UsageSeatTimeResponse["rows"][number];

export interface SeatTimeCardProps {
  /** `GET /v1/usage/seat-time` `rows`; undefined while it is read. */
  readonly rows: readonly SeatTimeRow[] | undefined;
  /** In place of the table when it could not be read. */
  readonly error?: ReactNode | undefined;
}

/** How long each team's agents held seats, a row per isolation level. */
export function SeatTimeCard({ rows, error }: SeatTimeCardProps): JSX.Element {
  const { locale } = useWerft();
  const messages = COST_CARDS_MESSAGES[locale].seatTime;
  const { format, usageCostTable } = OPERATIONS_MESSAGES[locale];
  // Whole hours, and minutes under an hour so a short use is no "0".
  const hours = (seconds: number) =>
    seconds > 0 && seconds < 3600
      ? format.duration(seconds)
      : messages.hours(format.count(Math.round(seconds / 3600)));
  return (
    <UsageCard card="seatTime" title={messages.time} note={messages.note}>
      {error ? (
        <div className="px-4">{error}</div>
      ) : (
        <TableContainer label={messages.time}>
          <Table
            compact
            stackOnPhone
            aria-busy={rows === undefined || undefined}
          >
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{messages.team}</TableHead>
                <TableHead scope="col">{messages.level}</TableHead>
                <TableHead scope="col" variant="numeric">
                  {messages.agents}
                </TableHead>
                <TableHead scope="col" variant="numeric">
                  {messages.time}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <Rows items={rows} columns={4} empty={messages.empty}>
                {(row) => {
                  const team = row.team?.name ?? usageCostTable.noAgent;
                  const level = messages.levels[row.isolation_level];
                  const agents = messages.agentCount(
                    format.count(row.agent_count),
                  );
                  return (
                    <TableRow key={`${row.team?.id} ${row.isolation_level}`}>
                      <TableCell summary={`${level} · ${agents}`}>
                        {team}
                      </TableCell>
                      <TableCell>{level}</TableCell>
                      <TableCell variant="numeric">{agents}</TableCell>
                      <TableCell variant="numeric" keepOnPhone>
                        {hours(row.seat_seconds)}
                      </TableCell>
                    </TableRow>
                  );
                }}
              </Rows>
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </UsageCard>
  );
}
