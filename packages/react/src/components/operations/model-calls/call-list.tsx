import type { ModelCall } from "@werft-ai/contracts";
import { cn, Skeleton } from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import { LoadMoreButton } from "../../list/load-more-button.tsx";
import {
  agentName,
  CallPlace,
  CallTime,
  CallWorkText,
  CopyNumber,
  TookText,
  turnless,
} from "./call-parts.tsx";
import { allTokens, callCacheShare } from "./figures.ts";
import {
  clock,
  clockSeconds,
  seconds,
  shortDate,
  shortNumber,
  wholeNumber,
  wholePercent,
} from "./format.ts";
import {
  AgentMark,
  ANSWER_COLOR,
  FIRST_COLOR,
  LINE_BUTTON,
  Marked,
  ModelName,
  ResultText,
  Swatch,
  useCallsMessages,
} from "./marks.tsx";

const DAY = 24 * 60 * 60 * 1_000;

export interface CallListProps {
  /** Undefined while read. */
  readonly calls: readonly ModelCall[] | undefined;
  /** How many the filters keep; undefined where that is not counted. */
  readonly total: number | undefined;
  /** Beside the count, such as when recording began. */
  readonly notes: readonly string[];
  readonly opened: string | undefined;
  readonly onOpen: (call: ModelCall) => void;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly onLoadMore: () => void;
  /** What the button brings. */
  readonly moreCount: number;
  readonly now: number;
  /** In place of the rows when there is none, or they could not be read. */
  readonly instead?: ReactNode;
}

/**
 * The calls, a line each where the list is 1020px wide or more, a row of two
 * lines below that, and a card each where it is narrow.
 */
export function CallList({
  calls,
  total,
  notes,
  opened,
  onOpen,
  hasMore,
  loadingMore,
  onLoadMore,
  moreCount,
  now,
  instead,
}: CallListProps): JSX.Element {
  const { m } = useCallsMessages();
  if (instead) return <div className="min-w-0">{instead}</div>;
  if (calls === undefined) return <ListBones />;
  const today = (call: ModelCall) =>
    Math.floor(Date.parse(call.ended_at) / DAY) === Math.floor(now / DAY);
  const days = calls.some((call) => !today(call));
  const longest = Math.max(
    0,
    ...calls.map(({ duration_ms }) => duration_ms ?? 0),
  );
  const scale = Math.max(10, Math.ceil(longest / 5_000) * 5);
  // The place takes what the others leave, so on one line they are no wider
  // than their usual words: a session's title is what tells calls apart.
  const heads: { words: string; className: string }[] = [
    {
      words: m.columnTime,
      className: cn("w-27", days ? "one-line:w-49" : "one-line:w-41"),
    },
    { words: m.result, className: "w-25" },
    {
      words: m.columnModel,
      className: "w-30 one-line:w-1/6",
    },
    {
      words: m.agent,
      className: cn("w-28 @7xl/calls:w-40", ROOMY),
    },
    { words: m.columnPlace, className: "" },
    {
      words: m.columnTokens,
      className: cn("w-20 text-right one-line:w-23", ROOMY),
    },
    { words: m.firstResponse, className: cn("w-19 text-right", ROOMY) },
    {
      words: m.took,
      className: "w-24 text-right one-line:w-36",
    },
  ];
  return (
    <div className="@container/calls min-w-0">
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-1 text-caption text-muted-foreground">
        <span>
          {total === undefined ? null : (
            <b className="font-medium text-control text-foreground tabular-nums">
              {m.calls(wholeNumber(total))}
            </b>
          )}
          {notes.map((note, index) => (
            <span key={note}>
              {total === undefined && index === 0 ? "" : " · "}
              {note}
            </span>
          ))}
        </span>
        <span className="flex flex-wrap gap-x-4">
          <span className="inline-flex items-center gap-1.5">
            <Swatch color={FIRST_COLOR} />
            {m.toFirst}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Swatch color={ANSWER_COLOR} />
            {m.answerBar(scale)}
          </span>
        </span>
      </div>
      {/* Its lines and a row's ground run past the words, to the card's edge. */}
      <div className="-mx-4">
        <table
          aria-label={m.list}
          className="w-full table-fixed border-collapse text-control @max-xl/calls:block"
        >
          <thead className={WIDE}>
            <tr className="h-9 border-b text-left text-caption text-muted-foreground">
              {heads.map(({ words, className }) => (
                <th
                  key={words}
                  scope="col"
                  title={words}
                  className={cn(
                    "truncate px-2 font-normal first:pl-4 last:pr-4",
                    className,
                  )}
                >
                  {words}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="@max-xl/calls:block">
            {calls.map((call) => (
              <CallRow
                key={call.id}
                call={call}
                dated={days}
                scaleMs={scale * 1_000}
                opened={call.id === opened}
                onOpen={() => onOpen(call)}
              />
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <LoadMoreButton
          hasMore={hasMore}
          loading={loadingMore}
          onLoadMore={onLoadMore}
          messages={{
            more: m.showMore(wholeNumber(moreCount)),
            loading: m.loading,
          }}
        />
        {total === undefined ? null : (
          <span className="text-caption text-subtle-foreground">
            {m.shown(wholeNumber(total), wholeNumber(calls.length))}
          </span>
        )}
      </div>
    </div>
  );
}

const CELL = "h-14 min-w-0 px-2 first:pl-4 one-line:h-10 one-line:py-0";
/** Shown in a row of columns, and in one with room for all of them. */
const WIDE = "@max-xl/calls:hidden";
const ROOMY = "@max-3xl/calls:hidden";

function CallRow({
  call,
  dated,
  scaleMs,
  opened,
  onOpen,
}: {
  readonly call: ModelCall;
  /** Some listed call is of another day, so each tells its date. */
  readonly dated: boolean;
  readonly scaleMs: number;
  readonly opened: boolean;
  readonly onOpen: () => void;
}) {
  const { m, locale } = useCallsMessages();
  const at = Date.parse(call.ended_at);
  const when = dated ? `${shortDate(at)} ${clock(at)}` : clockSeconds(at);
  const agent = agentName(call, m);
  const connection = call.connection_id ?? m.noConnection;
  const place = <CallPlace call={call} />;
  const model = <ModelName model={call.model} />;
  const number = <CopyNumber short value={call.id} name={m.numberOf.call} />;
  // Laid over the whole row, under the links and buttons in it.
  const open = (
    <button
      type="button"
      data-call={call.id}
      aria-label={m.open(`${when} ${m.results[call.result]} ${call.model}`)}
      className={cn(
        LINE_BUTTON,
        "text-link tabular-nums after:absolute after:inset-0 hover:underline",
      )}
      onClick={onOpen}
    >
      {when}
    </button>
  );
  return (
    <tr
      className={cn(
        "relative border-b hover:bg-hover @max-xl/calls:block",
        opened && "bg-active hover:bg-active",
      )}
    >
      <td className={cn(CELL, WIDE)}>
        <TwoLines fixed first={open} second={number} />
      </td>
      <td className={cn(CELL, WIDE)}>
        <ResultText result={call.result} />
      </td>
      <td className={cn(CELL, WIDE)} title={`${call.model} · ${connection}`}>
        <TwoLines first={model} second={connection} />
      </td>
      <td className={cn(CELL, ROOMY)} title={agent}>
        <Marked mark={<AgentMark id={call.agent_id} label={agent} />}>
          {agent}
        </Marked>
      </td>
      <td className={cn(CELL, WIDE, "py-2")}>
        <TwoLines whole first={place} second={<CallWorkText call={call} />} />
      </td>
      <td className={cn(CELL, ROOMY, "text-right")}>
        {call.tokens === null ? (
          "—"
        ) : (
          <TwoLines
            end
            fixed
            first={shortNumber(allTokens(call.tokens))}
            second={wholePercent(callCacheShare(call))}
          />
        )}
      </td>
      <td className={cn(CELL, ROOMY, "text-right tabular-nums")}>
        {seconds(call.first_response_ms, locale)}
      </td>
      <td className={cn(CELL, WIDE, "pr-4 text-right")}>
        <span className="block one-line:flex one-line:items-center one-line:justify-end one-line:gap-2">
          <TookText call={call} />
          <CallTime
            call={call}
            scaleMs={scaleMs}
            className="mt-1.5 one-line:mt-0 one-line:w-14 one-line:flex-none"
          />
        </span>
      </td>
      <td className="hidden px-4 py-3 @max-xl/calls:block">
        <div className="flex items-center justify-between gap-2.5">
          <span className="inline-flex min-w-0 items-center gap-2.5">
            {open}
            <ResultText result={call.result} />
          </span>
          <TookText call={call} />
        </div>
        <div className="my-1.5 grid justify-items-start gap-0.5">
          {place}
          <span className="flex flex-wrap items-center gap-x-1.5 text-caption text-subtle-foreground leading-4">
            <span>{agent}</span>
            {turnless(call) ? null : <span aria-hidden="true">·</span>}
            <CallWorkText call={call} />
          </span>
        </div>
        <div className="mt-1 mb-2 flex items-center justify-between gap-2.5 text-caption text-subtle-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            {model}
            <span className="truncate">· {connection}</span>
          </span>
          {number}
        </div>
        <CallTime call={call} scaleMs={scaleMs} />
      </td>
    </tr>
  );
}

function TwoLines({
  first,
  second,
  end = false,
  whole = false,
  fixed = false,
}: {
  readonly first: ReactNode;
  readonly second: ReactNode;
  readonly end?: boolean;
  /** `first` says itself where it is cut. */
  readonly whole?: boolean;
  /** On one line neither gives way, as a time and a number do not. */
  readonly fixed?: boolean;
}) {
  return (
    <span
      className={cn(
        "grid min-w-0 gap-0.5 one-line:flex one-line:items-center one-line:gap-2",
        end ? "justify-items-end one-line:justify-end" : "justify-items-start",
      )}
    >
      <span
        className={cn(
          "min-w-0 max-w-full leading-5",
          !whole && "truncate",
          // What tells rows apart keeps its words, up to the whole cell.
          "one-line:flex-none",
        )}
      >
        {first}
      </span>
      <span
        className={cn(
          "max-w-full truncate text-caption text-subtle-foreground leading-4 empty:hidden",
          fixed ? "one-line:flex-none" : "one-line:min-w-0",
        )}
      >
        {second}
      </span>
    </span>
  );
}

function ListBones() {
  const { m } = useCallsMessages();
  return (
    <div>
      <p className="m-0 flex min-h-7 items-center font-medium text-control">
        {m.loading}
      </p>
      {Array.from({ length: 10 }, (_, index) => index).map((index) => (
        <div key={index} className="flex h-11 items-center gap-4">
          {["9%", "11%", "13%", `${24 + ((index * 7) % 14)}%`, "8%"].map(
            (width) => (
              <Skeleton
                key={width}
                decorative
                width={width}
                height="calc(var(--spacing) * 3)"
              />
            ),
          )}
        </div>
      ))}
    </div>
  );
}
