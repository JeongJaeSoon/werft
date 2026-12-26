import {
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Skeleton,
  TOUCH_CLASS,
} from "@werft-ai/ui";
import { ChevronRight, CircleHelp } from "lucide-react";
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
import type { CallFigures } from "./graph-views.ts";
import {
  CARD,
  ConnectionDot,
  LINE_BUTTON,
  LINK_BUTTON,
  useCallsMessages,
} from "./marks.tsx";
import type { CallsView, ModelCallsMessages } from "./messages.ts";

export interface CallSummaryProps {
  /** All the figures of what is listed; undefined while read. */
  readonly shown: CallFigures | undefined;
  readonly slowCount: number;
  /** The calls kept by every filter but the result's, by their result. */
  readonly results: CallFigures["results"];
  readonly onView: (view: CallsView) => void;
  /** Keeps the failed or the slow calls; undefined where they are kept now. */
  readonly onFailed?: (() => void) | undefined;
  readonly onSlow?: (() => void) | undefined;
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
  slowCount,
  results,
  onView,
  onFailed,
  onSlow,
  error,
  connections,
  connectionsError,
  picked,
  onPick,
  now,
}: CallSummaryProps): JSX.Element {
  const { m, locale } = useCallsMessages();
  const failed = failedOf(results);
  return (
    <section
      data-slot="call-summary"
      aria-label={m.title}
      className={cn(CARD, "py-1")}
    >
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
          >
            {slowCount > 0 && onSlow ? (
              <button type="button" className={LINK_BUTTON} onClick={onSlow}>
                {m.seeSlow(wholeNumber(slowCount))}
              </button>
            ) : null}
          </Figure>
        </div>
      )}
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would need a visible legend */}
      <div role="group" aria-label={m.connections} className="border-t">
        {connectionsError ?? (
          <Connections
            connections={connections}
            picked={picked}
            onPick={onPick}
            now={now}
          />
        )}
      </div>
    </section>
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
  readonly children: ReactNode;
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
          <b className="font-medium font-mono text-title">{value}</b>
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
  if (call_count === 0) return "";
  return failed_count > 0
    ? m.failedOf(wholeNumber(call_count), wholeNumber(failed_count))
    : m.allSucceeded(wholeNumber(call_count));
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
                        name === "problems" || connection.state === "idle"
                          ? m.states[connection.state]
                          : "",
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
