import { MODEL_CALL_RESULT_VALUES } from "@werft-ai/contracts";
import {
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Skeleton,
  StatValue,
  TOUCH_CLASS,
} from "@werft-ai/ui";
import { ChevronDown, ChevronRight, CircleHelp } from "lucide-react";
import { type JSX, type ReactNode, useId, useState } from "react";

import type { Locale } from "../../../messages/index.ts";
import {
  allTokens,
  type CallConnection,
  cacheShare,
  callsOf,
  connectionLine,
  failedOf,
  problemCounts,
  successRate,
} from "./figures.ts";
import {
  percent,
  seconds,
  shortNumber,
  whenWords,
  wholeNumber,
} from "./format.ts";
import {
  type CallFigures,
  TOKEN_KINDS,
  tokenName,
  WITHIN_95_COLOR,
} from "./graph-views.ts";
import {
  CARD,
  ConnectionDot,
  colorOf,
  FIRST_COLOR,
  LINE_BUTTON,
  LINK_BUTTON,
  Swatch,
  useCallsMessages,
} from "./marks.tsx";
import type { CallsView, ModelCallsMessages } from "./messages.ts";

export interface CallSummaryProps {
  /** All the figures of what is listed; undefined while read. */
  readonly shown: CallFigures | undefined;
  /** The calls kept by every filter but the result's, by their result. */
  readonly results: CallFigures["results"];
  /** The median of the whole time; undefined while read. */
  readonly tookP50Ms: number | null | undefined;
  /** What the figures are made of shows under them. */
  readonly detailed: boolean;
  readonly onDetailedChange: (detailed: boolean) => void;
  readonly onView: (view: CallsView) => void;
  /** Keeps the failed calls; undefined where they are kept now. */
  readonly onFailed?: (() => void) | undefined;
  /** In place of the figures when they could not be read. */
  readonly error?: ReactNode;
  /** Undefined while read. */
  readonly connections: readonly CallConnection[] | undefined;
  readonly connectionsError?: ReactNode;
  readonly picked: readonly string[];
  readonly onPick: (connection: string) => void;
  readonly now: number;
}

/** Under the graph: three figures in one line, the connections in the next. */
export function CallSummary({
  shown,
  results,
  tookP50Ms,
  detailed,
  onDetailedChange,
  onView,
  onFailed,
  error,
  connections,
  connectionsError,
  picked,
  onPick,
  now,
}: CallSummaryProps): JSX.Element {
  const { m, locale } = useCallsMessages();
  const madeId = useId();
  const failed = failedOf(results);
  return (
    <section data-slot="call-summary" aria-label={m.title} className={CARD}>
      {error ?? (
        <div className="grid grid-cols-3">
          <Figure
            name={m.successRate}
            value={shown && percent(successRate(results))}
            onPress={() => onView("calls")}
          >
            {failed > 0 && onFailed ? (
              <button type="button" className={LINK_BUTTON} onClick={onFailed}>
                {m.seeFailed(wholeNumber(failed))}
              </button>
            ) : null}
          </Figure>
          <Figure
            name={m.cacheRate}
            value={shown && percent(cacheShare(shown.tokens))}
            onPress={() => onView("tokens")}
          >
            {shown && callsOf(shown.results) > 0 ? (
              <span className="text-caption text-subtle-foreground">
                {m.tokens(shortNumber(allTokens(shown.tokens)))}
              </span>
            ) : null}
          </Figure>
          <Figure
            name={m.firstMedian}
            value={shown && seconds(shown.first_response.p50_ms, locale)}
            onPress={() => onView("speed")}
          />
        </div>
      )}
      {error === undefined && detailed ? (
        <Made id={madeId} shown={shown} tookP50Ms={tookP50Ms} />
      ) : null}
      <div className="flex items-start gap-x-3 border-t max-md:flex-col max-md:items-stretch">
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would need a visible legend */}
        <div role="group" aria-label={m.connections} className="min-w-0 flex-1">
          {connectionsError ?? (
            <Connections
              connections={connections}
              picked={picked}
              onPick={onPick}
              now={now}
            />
          )}
        </div>
        {error === undefined ? (
          <button
            type="button"
            aria-expanded={detailed}
            aria-controls={detailed ? madeId : undefined}
            onClick={() => onDetailedChange(!detailed)}
            className={cn(
              LINE_BUTTON,
              "inline-flex min-h-11 flex-none items-center gap-1.5 whitespace-nowrap text-muted-foreground hover:text-foreground max-md:border-t",
            )}
          >
            {detailed ? m.less : m.more}
            <ChevronDown
              aria-hidden="true"
              className={cn("size-3.5", detailed && "rotate-180")}
            />
          </button>
        ) : null}
      </div>
    </section>
  );
}

interface Share {
  readonly name: string;
  readonly value: string;
  /** Its part of the bar; a figure with none is of something else. */
  readonly part?: { readonly size: number; readonly color: string };
}

/** What each figure is made of, under it; on a phone, one after another by name. */
function Made({
  id,
  shown,
  tookP50Ms,
}: {
  readonly id: string;
  readonly shown: CallFigures | undefined;
  readonly tookP50Ms: number | null | undefined;
}) {
  const { m, locale } = useCallsMessages();
  const time = (ms: number | null | undefined) =>
    ms === undefined ? "" : seconds(ms, locale);
  const { p50_ms: median, p95_ms: within } = shown?.first_response ?? {
    p50_ms: null,
    p95_ms: null,
  };
  const groups: readonly { name: string; shares: readonly Share[] }[] = [
    {
      name: m.successRate,
      shares: MODEL_CALL_RESULT_VALUES.flatMap((result) => {
        const calls = shown?.results[result] ?? 0;
        return calls === 0
          ? []
          : [
              {
                name: m.results[result],
                value: wholeNumber(calls),
                part: { size: calls, color: colorOf(result) },
              },
            ];
      }),
    },
    {
      name: m.cacheRate,
      shares: TOKEN_KINDS.map(({ kind, color }) => ({
        name: tokenName(m, kind),
        value: shown ? shortNumber(shown.tokens[kind]) : "",
        part: { size: shown?.tokens[kind] ?? 0, color },
      })),
    },
    {
      name: m.firstMedian,
      shares: [
        {
          name: m.median,
          value: shown ? time(median) : "",
          part: { size: median ?? 0, color: FIRST_COLOR },
        },
        {
          name: m.within95,
          value: shown ? time(within) : "",
          part: {
            size: Math.max(0, (within ?? 0) - (median ?? 0)),
            color: WITHIN_95_COLOR,
          },
        },
        { name: m.tookMedian, value: time(tookP50Ms) },
      ],
    },
  ];
  return (
    <div
      id={id}
      data-slot="call-figures"
      className="grid grid-cols-3 pt-1 pb-4 max-md:grid-cols-1 max-md:border-t"
    >
      {groups.map(({ name, shares }) => (
        <div
          key={name}
          className="min-w-0 not-first:ml-4 not-first:border-l not-first:pl-4 max-md:pt-3 max-md:not-first:mt-4 max-md:not-first:ml-0 max-md:not-first:border-t max-md:not-first:border-l-0 max-md:not-first:pl-0"
        >
          <h3 className="m-0 mb-2 font-medium text-control md:sr-only">
            {name}
          </h3>
          <span
            aria-hidden="true"
            className="flex h-1.5 gap-px overflow-hidden rounded-full bg-chart-track"
          >
            {shares.map(({ name: share, part }) =>
              part && part.size > 0 ? (
                <span
                  key={share}
                  className="min-w-0.75"
                  style={{ flexGrow: part.size, background: part.color }}
                />
              ) : null,
            )}
          </span>
          <dl className="m-0 mt-3 flex flex-wrap gap-x-5 gap-y-2">
            {shares.map(({ name: share, value, part }) => (
              <div key={share}>
                <dt className="flex items-center gap-1.5 whitespace-nowrap text-caption text-muted-foreground">
                  {part ? <Swatch color={part.color} /> : null}
                  {share}
                </dt>
                <dd className="m-0 mt-0.5 min-h-5 font-medium text-control tabular-nums">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}

function Figure({
  name,
  value,
  onPress,
  children,
}: {
  readonly name: string;
  readonly value: string | undefined;
  readonly onPress: () => void;
  readonly children?: ReactNode;
}) {
  const { m } = useCallsMessages();
  return (
    <div className="flex min-h-11 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 not-first:ml-4 not-first:border-l not-first:pl-4 max-xl:flex-col max-xl:items-start max-xl:justify-center max-xl:py-2 max-md:justify-start max-md:not-first:ml-2.5 max-md:not-first:pl-2.5">
      <button
        type="button"
        title={m.seeInGraph}
        onClick={onPress}
        className={cn(
          LINE_BUTTON,
          "group flex min-h-7 min-w-0 items-baseline gap-2.5 whitespace-nowrap max-md:min-h-11 max-md:flex-col max-md:justify-end max-md:gap-0.5 max-md:whitespace-normal",
        )}
      >
        <span className="text-caption text-muted-foreground group-hover:text-foreground group-hover:underline">
          {name}
        </span>
        {value === undefined ? (
          <Skeleton
            inline
            decorative
            width="calc(var(--spacing) * 16)"
            height="1lh"
          />
        ) : (
          <StatValue asChild>
            <b>{value}</b>
          </StatValue>
        )}
      </button>
      {children}
    </div>
  );
}

const factOf = (
  connection: CallConnection,
  m: ModelCallsMessages,
  locale: Locale,
) => {
  const { state, call_count, failed_count, first_response_p50_ms } = connection;
  if (state === "idle") return "";
  if (state === "slow") {
    return m.firstResponseOf(seconds(first_response_p50_ms, locale));
  }
  // One with none failed says so by being normal.
  return failed_count > 0
    ? m.failedOf(wholeNumber(call_count), wholeNumber(failed_count))
    : "";
};

type Fold = "problems" | "fine";

/** However many connections there are, one line: the worst by name, the rest counted. */
function Connections({
  connections,
  picked,
  onPick,
  now,
}: Pick<CallSummaryProps, "connections" | "picked" | "onPick" | "now">) {
  const { m, locale } = useCallsMessages();
  const id = useId();
  const [open, setOpen] = useState<Partial<Record<Fold, boolean>>>({});
  const line = connectionLine(connections ?? []);
  const total = connections?.length ?? 0;
  const latest = ({ last_failed_at, succeeded_since }: CallConnection) =>
    last_failed_at === null
      ? ""
      : m.lastFailure(
          whenWords(Date.parse(last_failed_at), now, locale),
          wholeNumber(succeeded_since),
        );
  const told = (...facts: readonly string[]) =>
    facts.filter(Boolean).join(" · ");
  const pick = (connection: CallConnection) => ({
    type: "button" as const,
    "aria-pressed": picked.includes(connection.connection_id),
    title: told(
      connection.connection_id,
      factOf(connection, m, locale),
      latest(connection),
    ),
    onClick: () => onPick(connection.connection_id),
  });

  const fine = line.fine.filter(({ state }) => state === "ok").length;
  const idle = line.fine.length - fine;
  const [worst] = line.problems;
  const folds: {
    name: Fold;
    list: readonly CallConnection[];
    words: ReactNode;
  }[] = [
    {
      name: "problems",
      list: line.problems,
      words: (
        <>
          {worst === undefined ? null : <ConnectionDot state={worst.state} />}
          {m.moreProblems(line.problems.length)}
          <span className="text-caption md:hidden">
            {problemCounts(line.problems)
              .map(([state, count]) => `${m.states[state]} ${count}`)
              .join(" · ")}
          </span>
        </>
      ),
    },
    {
      name: "fine",
      list: line.fine,
      words:
        idle === 0
          ? m.normal(fine)
          : fine === 0
            ? m.idleCount(idle)
            : m.normalAndIdle(fine, idle),
    },
  ];
  const kept = folds.filter(({ list }) => list.length > 0);

  return (
    <>
      <div className="flex min-h-11 flex-wrap items-center gap-x-2 max-md:py-1.5">
        <span className="mr-2 inline-flex items-center gap-0.5 text-caption text-muted-foreground max-md:mr-0 max-md:w-full">
          {m.connections}
          {total > line.named.length ? (
            <b className="ml-1 font-medium text-foreground tabular-nums">
              {total}
            </b>
          ) : null}
          <StateRules />
        </span>
        {connections === undefined ? (
          <Skeleton inline decorative width="40%" height="1lh" />
        ) : (
          line.named.map((connection) => (
            <button
              key={connection.connection_id}
              {...pick(connection)}
              className={cn(
                LINE_BUTTON,
                "inline-flex min-h-7 min-w-0 max-w-full items-center gap-1.5 whitespace-nowrap rounded-control px-2 hover:bg-hover aria-pressed:bg-active max-md:min-h-11 max-md:w-full max-md:rounded-none max-md:px-0",
              )}
            >
              <ConnectionDot state={connection.state} />
              <b className="min-w-0 max-w-55 truncate font-medium">
                {connection.connection_id}
              </b>
              <span className="text-caption text-subtle-foreground max-md:ml-auto">
                {told(
                  m.states[connection.state],
                  factOf(connection, m, locale),
                )}
              </span>
            </button>
          ))
        )}
        {kept.map(({ name, list, words }) => {
          const on = list.filter(({ connection_id }) =>
            picked.includes(connection_id),
          ).length;
          return (
            <button
              key={name}
              type="button"
              aria-expanded={open[name] === true}
              aria-controls={`${id}${name}`}
              className={cn(
                LINE_BUTTON,
                "inline-flex min-h-7 items-center gap-1.5 whitespace-nowrap rounded-control px-2 text-muted-foreground hover:bg-hover max-md:min-h-11 max-md:pl-0",
              )}
              onClick={() => setOpen({ ...open, [name]: open[name] !== true })}
            >
              <ChevronRight
                aria-hidden="true"
                className={cn("size-3.5 flex-none", open[name] && "rotate-90")}
              />
              {words}
              {on > 0 ? (
                <span className="text-caption">{m.picked(on)}</span>
              ) : null}
            </button>
          );
        })}
      </div>
      {kept.map(({ name, list }) => (
        <ul
          key={name}
          id={`${id}${name}`}
          hidden={open[name] !== true}
          className={cn(
            "m-0 list-none gap-x-8 p-0 pb-2",
            open[name] && "grid",
            name === "problems" ? "md:grid-cols-2" : "md:grid-cols-3",
          )}
        >
          {open[name] !== true
            ? null
            : list.map((connection) => (
                <li key={connection.connection_id} className="min-w-0 border-t">
                  <button
                    {...pick(connection)}
                    className={cn(
                      LINE_BUTTON,
                      "flex min-h-9 w-full items-center justify-between gap-3 hover:bg-hover aria-pressed:bg-active max-md:min-h-11 max-md:flex-wrap max-md:justify-start max-md:gap-x-2 max-md:gap-y-0 max-md:py-1.5",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2 max-md:w-full">
                      <ConnectionDot state={connection.state} />
                      <span className="truncate">
                        {connection.connection_id}
                      </span>
                    </span>
                    <span className="flex-none text-caption text-subtle-foreground max-md:flex-initial max-md:pl-3.5">
                      {told(
                        m.states[connection.state],
                        factOf(connection, m, locale),
                        latest(connection),
                      )}
                    </span>
                  </button>
                </li>
              ))}
        </ul>
      ))}
    </>
  );
}

function StateRules() {
  const { m } = useCallsMessages();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={m.connectionsHelp}
          className={cn(
            TOUCH_CLASS,
            "inline-grid size-5 place-items-center rounded-(--werft-radius-sm) border-0 bg-transparent p-0 text-subtle-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus-ring max-md:size-7",
          )}
        >
          <CircleHelp aria-hidden="true" className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start">
        {m.stateRules.map((rule) => (
          <span key={rule} className="block">
            {rule}
          </span>
        ))}
      </PopoverContent>
    </Popover>
  );
}
