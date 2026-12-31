import {
  Button,
  cn,
  ModelMark,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
  TOUCH_CLASS,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@werft-ai/ui";
import { ChevronRight, X } from "lucide-react";
import {
  type JSX,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { callsOf, PIECES, pieceOf, shortModel } from "./figures.ts";
import {
  intervalWords,
  seconds,
  shortNumber,
  whenWords,
  wholeNumber,
} from "./format.ts";
import {
  barAt,
  CallPlot,
  PLOT_HEIGHT,
  type PlotFrame,
  plotFrame,
  xOf,
} from "./graph-plot.tsx";
import { placeMarks } from "./graph-shape.ts";
import {
  type CallBar,
  type CallFigures,
  type CallRange,
  type CallSpell,
  GRAPH_VIEWS,
  isRange,
  spellWords,
  TOKEN_KINDS,
  tokenName,
  WITHIN_95_COLOR,
  wordsOf,
} from "./graph-views.ts";
import {
  CARD,
  FIRST_COLOR,
  LINE_BUTTON,
  LINK_BUTTON,
  PIECE_COLOR,
  Swatch,
  useCallsMessages,
} from "./marks.tsx";
import type { CallsView } from "./messages.ts";

const VIEWS: readonly CallsView[] = ["calls", "tokens", "speed"];
/** A press that moved less than this is a press, not a drag. */
const DRAG_PX = 5;
/** Where nothing has a size: a server, or a test's DOM. */
const WIDTH_UNMEASURED = 800;

export interface CallGraphProps {
  readonly view: CallsView;
  readonly onViewChange: (view: CallsView) => void;
  /** The bars of the whole period under the filters; undefined while read. */
  readonly bars: readonly CallBar[] | undefined;
  /** All the figures of what is listed; undefined while read. */
  readonly shown: CallFigures | undefined;
  /** Half the listed calls took this or less; read for the speed view alone. */
  readonly tookP50Ms: number | null | undefined;
  readonly spells: readonly CallSpell[];
  readonly range: CallRange | undefined;
  readonly onRangeChange: (range: CallRange | undefined) => void;
  /** When recording began, if any call was ever recorded. */
  readonly recordedSince: number | undefined;
  /** Calls of the period, whatever the filters keep. */
  readonly periodCalls: number;
  readonly now: number;
  /** In place of the drawing when it could not be read. */
  readonly error?: ReactNode;
}

/** The calls over the period, by one of three views, and a part of it picked. */
export function CallGraph(props: CallGraphProps): JSX.Element {
  const { view, onViewChange, bars, error } = props;
  const { m } = useCallsMessages();
  const titleId = useId();
  return (
    <section data-slot="call-graph" aria-labelledby={titleId} className={CARD}>
      <div className="mb-2 flex min-h-7 flex-wrap items-center gap-2">
        <h2
          id={titleId}
          className="m-0 min-w-0 flex-1 truncate font-semibold text-control leading-5"
        >
          {m.graph}
        </h2>
        <SegmentedControl
          aria-label={m.graphShows}
          value={view}
          onValueChange={(value) => onViewChange(value as CallsView)}
          className="max-md:order-2 max-md:w-full max-md:*:flex-1 max-md:*:justify-center"
        >
          {VIEWS.map((name) => (
            <SegmentedControlItem key={name} value={name}>
              {m.views[name]}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      {error ??
        (bars === undefined ? (
          <GraphBones />
        ) : (
          <Graph {...props} bars={bars} />
        ))}
    </section>
  );
}

function GraphBones() {
  const { m } = useCallsMessages();
  return (
    <div
      className="flex items-end justify-between"
      style={{ height: PLOT_HEIGHT }}
    >
      <span className="sr-only">{m.loading}</span>
      {Array.from({ length: 24 }, (_, index) => index).map((index) => (
        <Skeleton
          key={index}
          decorative
          shape="block"
          width="2%"
          height={`${40 + ((index * 37) % 55)}%`}
        />
      ))}
    </div>
  );
}

function useWidth() {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(WIDTH_UNMEASURED);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    const measure = () => {
      if (element.clientWidth > 0) setWidth(element.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  return [box, width] as const;
}

/** Bars `a` to `b`, in either order. */
interface Span {
  readonly a: number;
  readonly b: number;
}

function Graph({
  view,
  bars,
  shown,
  tookP50Ms,
  spells,
  range,
  onRangeChange,
  recordedSince,
  periodCalls,
  now,
}: CallGraphProps & { readonly bars: readonly CallBar[] }) {
  const { m, locale } = useCallsMessages();
  const helpId = useId();
  const [box, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  /** Being picked: by a drag of the pointer, or by Shift and the arrows. */
  const [picking, setPicking] = useState<Span | null>(null);
  const [said, setSaid] = useState("");
  const [allSpells, setAllSpells] = useState(false);
  const press = useRef<{ bar: number; x: number; moved: boolean } | null>(null);
  const cursor = useRef<number | null>(null);

  const last = bars.length - 1;
  const counted = bars.some((bar) => callsOf(bar.results) > 0);
  const timed = bars.some((bar) => bar.first_response.p50_ms !== null);
  const frame = plotFrame(width, bars, view !== "speed" && timed);
  const spanned = ({ a, b }: Span): CallRange => ({
    from: bars[Math.min(a, b)]?.from ?? frame.from,
    to: bars[Math.max(a, b)]?.to ?? frame.to,
  });
  const chosen = picking === null ? range : spanned(picking);
  const words = (part: CallRange) =>
    intervalWords(part.from, part.to, now, locale);

  const settle = () => {
    press.current = null;
    cursor.current = null;
    setPicking(null);
    setHover(null);
  };
  const choose = (span: Span) => {
    const next = spanned(span);
    const whole = next.from === frame.from && next.to === frame.to;
    settle();
    onRangeChange(whole || isRange(range, next) ? undefined : next);
  };
  const barOf = (event: PointerEvent<HTMLElement>) =>
    barAt(
      frame,
      bars.length,
      event.clientX - event.currentTarget.getBoundingClientRect().left,
    );

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || onButton(event)) return;
    const bar = barOf(event);
    cursor.current = null;
    press.current = { bar, x: event.clientX, moved: false };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const start = press.current;
    if (start === null && onButton(event)) {
      setHover(null);
      return;
    }
    const bar = barOf(event);
    if (start !== null) {
      if (Math.abs(event.clientX - start.x) > DRAG_PX) start.moved = true;
      if (start.moved) setPicking({ a: start.bar, b: bar });
      return;
    }
    if (event.pointerType !== "touch") setHover(bar);
  };
  const onPointerUp = (event: PointerEvent<HTMLElement>) => {
    const start = press.current;
    if (start === null) return;
    choose({ a: start.bar, b: start.moved ? barOf(event) : start.bar });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    const at = cursor.current;
    const to = {
      ArrowLeft: (at ?? last + 1) - 1,
      ArrowRight: (at ?? -1) + 1,
      Home: 0,
      End: last,
    }[event.key];
    if (to === undefined) {
      if (event.key === "Escape") {
        settle();
        onRangeChange(undefined);
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        const bar = at ?? last;
        choose(picking ?? { a: bar, b: bar });
      }
      return;
    }
    event.preventDefault();
    const next = Math.max(0, Math.min(last, to));
    const bar = bars[next];
    if (bar === undefined) return;
    cursor.current = next;
    setHover(next);
    const span = event.shiftKey
      ? { a: picking?.a ?? Math.max(0, Math.min(last, at ?? next)), b: next }
      : null;
    setPicking(span);
    const figures = wordsOf(view, bar, m, locale).map((pair) => pair.join(" "));
    setSaid(
      [words(span === null ? bar : spanned(span)), ...figures].join(", "),
    );
  };

  const active = spells.find((spell) => isRange(range, spell));
  const inOrder =
    active === undefined
      ? spells
      : [active, ...spells.filter((spell) => spell !== active)];
  const [hidden, setHidden] = useState(false);
  const crowded = hidden && spells.length > 1;

  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset takes no focus of its own */}
      <div
        ref={box}
        role="group"
        aria-label={m.graphOf(m.views[view])}
        aria-describedby={helpId}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrows move through its bars
        tabIndex={0}
        className="relative cursor-crosshair touch-pan-y select-none rounded-(--werft-radius-key) focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-6"
        style={{ height: PLOT_HEIGHT }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={settle}
        onPointerLeave={() => {
          if (press.current === null && cursor.current === null) setHover(null);
        }}
        onKeyDown={onKeyDown}
        onBlur={(event) => {
          if (event.target === event.currentTarget) settle();
        }}
      >
        <CallPlot
          view={view}
          bars={bars}
          frame={frame}
          spells={spells}
          chosen={chosen}
          part={picking === null ? shown : undefined}
          hover={picking !== null && press.current !== null ? null : hover}
          recordedSince={
            recordedSince !== undefined && recordedSince > frame.from
              ? Math.min(recordedSince, frame.to)
              : undefined
          }
        />
        <SpellMarks
          spells={inOrder}
          active={active}
          frame={frame}
          now={now}
          onPick={onRangeChange}
          onHidden={setHidden}
        />
        {counted ? null : (
          <p className="absolute inset-0 bottom-5.5 m-0 grid place-items-center text-control text-muted-foreground">
            {periodCalls > 0 ? m.unmatched : m.nonePeriod}
          </p>
        )}
        {hover === null || press.current !== null ? null : (
          <BarTip
            view={view}
            bar={bars[hover]}
            before={
              recordedSince === undefined ||
              (bars[hover]?.to ?? 0) <= recordedSince
            }
            words={words}
            frame={frame}
          />
        )}
      </div>
      <GraphTable view={view} bars={bars} words={words} />
      <div className="mt-2 flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <GraphKeys view={view} bars={bars} shown={shown} took={tookP50Ms} />
        {chosen === undefined ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="max-w-full"
            aria-label={m.remove(words(chosen))}
            onClick={() => onRangeChange(undefined)}
          >
            <span className="truncate">{words(chosen)}</span>
            <X aria-hidden="true" className="size-3" />
          </Button>
        )}
      </div>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-0.5 text-caption leading-5">
        <p
          className={cn(
            "m-0 flex flex-wrap gap-x-4",
            active === undefined
              ? "text-subtle-foreground"
              : "text-(color:--werft-tone-attention-fg)",
          )}
        >
          {active === undefined
            ? counted || range !== undefined
              ? m.drag
              : null
            : sayings(active, now, m, locale).map((saying) => (
                <span key={saying}>{saying}</span>
              ))}
        </p>
        {crowded ? (
          <button
            type="button"
            aria-expanded={allSpells}
            className={cn(
              LINK_BUTTON,
              "inline-flex items-center gap-1 text-muted-foreground",
            )}
            onClick={() => setAllSpells(!allSpells)}
          >
            <ChevronRight
              aria-hidden="true"
              className={cn("size-3.5", allSpells && "rotate-90")}
            />
            {m.allSpells(spells.length)}
          </button>
        ) : null}
        {crowded && allSpells ? (
          <ul className="m-0 w-full list-none p-0 pt-1">
            {spells.map((spell) => {
              const { all, when } = spellWords(spell, now, m, locale);
              return (
                <li key={`${spell.from} ${spell.model}`} className="border-t">
                  <button
                    type="button"
                    aria-pressed={spell === active}
                    className={cn(
                      LINE_BUTTON,
                      "flex min-h-9 w-full flex-wrap items-center justify-between gap-x-3 py-1.5 hover:bg-hover aria-pressed:bg-active max-lg:min-h-11",
                    )}
                    onClick={() =>
                      onRangeChange(spell === active ? undefined : spell)
                    }
                  >
                    <span className="flex min-w-0 flex-wrap gap-x-3">
                      {when}
                      <span className="text-caption text-subtle-foreground">
                        {all}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-caption text-subtle-foreground">
                      <ModelMark model={spell.model} />
                      <span>
                        {shortModel(spell.model)} ·{" "}
                        {m.failedCount(wholeNumber(spell.failed))}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
      <p id={helpId} className="sr-only">
        {m.graphKeys}
      </p>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
    </>
  );
}

const onButton = ({ target }: PointerEvent<HTMLElement>) =>
  target instanceof Element && target.closest("button") !== null;

/** What happened in a busy time: the model, then the others beside it. */
function sayings(
  spell: CallSpell,
  now: number,
  m: ReturnType<typeof useCallsMessages>["m"],
  locale: ReturnType<typeof useCallsMessages>["locale"],
): string[] {
  const { all } = spellWords(spell, now, m, locale);
  const n = wholeNumber;
  return [
    m.spellFailed(
      all,
      shortModel(spell.model),
      n(spell.calls),
      n(spell.failed),
    ),
    ...(spell.otherCalls === 0
      ? []
      : [
          spell.otherFailed === 0
            ? m.othersSucceeded(n(spell.otherCalls))
            : m.othersFailed(n(spell.otherCalls), n(spell.otherFailed)),
        ]),
    m.lastFailure(
      whenWords(spell.lastFailedAt, now, locale),
      n(spell.succeededSince),
    ),
  ];
}

/**
 * Each busy time's name over its own hours. One that would lie over another
 * stays a tint, and is told of in the list under the graph.
 */
function SpellMarks({
  spells,
  active,
  frame,
  now,
  onPick,
  onHidden,
}: {
  readonly spells: readonly CallSpell[];
  readonly active: CallSpell | undefined;
  readonly frame: PlotFrame;
  readonly now: number;
  readonly onPick: (range: CallRange | undefined) => void;
  readonly onHidden: (hidden: boolean) => void;
}) {
  const { m, locale } = useCallsMessages();
  const lane = useRef<HTMLDivElement>(null);
  const [lefts, setLefts] = useState<readonly (number | null)[]>([]);
  // Placed by how wide each name came out, so after every drawing; the state
  // is kept when nothing moved.
  useLayoutEffect(() => {
    const names = [...(lane.current?.querySelectorAll("button") ?? [])];
    const next = placeMarks(
      spells.map((spell, index) => ({
        from: xOf(frame, spell.from),
        to: xOf(frame, spell.to),
        width: names[index]?.offsetWidth ?? 0,
      })),
      frame.right,
    );
    if (next.join() === lefts.join() && next.length === lefts.length) return;
    setLefts(next);
    onHidden(next.includes(null));
  });
  return (
    <div ref={lane}>
      {spells.map((spell, index) => {
        const { who, when } = spellWords(spell, now, m, locale);
        const on = spell === active;
        const left = lefts[index];
        return (
          <Tooltip
            key={`${spell.from} ${spell.model} ${spell.connections.join()}`}
            {...(on ? { open: false } : {})}
          >
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-pressed={on}
                className={cn(
                  TOUCH_CLASS,
                  "absolute top-1 inline-flex h-6 max-w-full items-center gap-1 whitespace-nowrap rounded-(--werft-radius-key) border-0 bg-(color:--werft-tone-attention-bg) px-2 font-medium text-(color:--werft-tone-attention-fg) text-caption hover:underline focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-1 aria-pressed:underline",
                  left === null && "invisible",
                )}
                style={{ left: left ?? 0 }}
                onClick={() => onPick(on ? undefined : spell)}
              >
                <span className="max-w-50 truncate">{who}</span>
                {m.busyMark(wholeNumber(spell.failed))}
              </button>
            </TooltipTrigger>
            <TooltipContent align="start">
              {[when, ...sayings(spell, now, m, locale)].map((line) => (
                <span key={line} className="block">
                  {line}
                </span>
              ))}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

function BarTip({
  view,
  bar,
  before,
  words,
  frame,
}: {
  readonly view: CallsView;
  readonly bar: CallBar | undefined;
  /** The whole bar is from before anything was recorded. */
  readonly before: boolean;
  readonly words: (range: CallRange) => string;
  readonly frame: PlotFrame;
}) {
  const { m, locale } = useCallsMessages();
  if (bar === undefined) return null;
  const x = xOf(frame, (bar.from + bar.to) / 2);
  const beside =
    x > frame.width / 2
      ? { right: Math.max(0, frame.width - x + 14) }
      : { left: x + 14 };
  return (
    <div
      aria-hidden="true"
      data-slot="call-tip"
      className="pointer-events-none absolute top-8.5 z-5 min-w-40 whitespace-nowrap rounded-control bg-popover px-2.5 py-1.5 text-caption leading-4.5 shadow-pop"
      style={beside}
    >
      <b className="font-medium">{words(bar)}</b>
      {before ? (
        <div>{m.before}</div>
      ) : (
        wordsOf(view, bar, m, locale).map(([name, value]) => (
          <div key={name} className="flex justify-between gap-4">
            <span className="text-muted-foreground">{name}</span>
            <span className="tabular-nums">{value}</span>
          </div>
        ))
      )}
    </div>
  );
}

/** The drawing's figures as words, for whoever cannot see it. */
function GraphTable({
  view,
  bars,
  words,
}: {
  readonly view: CallsView;
  readonly bars: readonly CallBar[];
  readonly words: (range: CallRange) => string;
}) {
  const { m, locale } = useCallsMessages();
  const rows = bars.filter((bar) => callsOf(bar.results) > 0);
  const [first] = rows;
  if (first === undefined) return null;
  return (
    <div className="sr-only">
      <table>
        <caption>{m.views[view]}</caption>
        <thead>
          <tr>
            <th scope="col">{m.time}</th>
            {wordsOf(view, first, m, locale).map(([name]) => (
              <th key={name} scope="col">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((bar) => (
            <tr key={bar.from}>
              <th scope="row">{words(bar)}</th>
              {wordsOf(view, bar, m, locale).map(([name, value]) => (
                <td key={name}>{value}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Key({
  color,
  line,
  name,
  value,
}: {
  readonly color?: string;
  readonly line?: boolean;
  readonly name: string;
  readonly value?: string | undefined;
}) {
  return (
    <li className="inline-flex items-center gap-1.5 whitespace-nowrap">
      {color === undefined ? null : (
        <Swatch color={color} line={line === true} />
      )}
      {name}
      {value === undefined ? null : (
        <b className="font-medium text-foreground tabular-nums">{value}</b>
      )}
    </li>
  );
}

/** What each colour is, with the figure of all that is listed. */
function GraphKeys({
  view,
  bars,
  shown,
  took,
}: {
  readonly view: CallsView;
  readonly bars: readonly CallBar[];
  readonly shown: CallFigures | undefined;
  readonly took: number | null | undefined;
}) {
  const { m, locale } = useCallsMessages();
  const [line] = GRAPH_VIEWS[view].lines;
  const time = (ms: number | null | undefined) =>
    ms === undefined ? undefined : seconds(ms, locale);
  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-caption text-muted-foreground">
      {view === "calls" ? (
        <>
          {PIECES.filter(
            (piece) =>
              piece === "succeeded" ||
              bars.some((bar) => pieceOf(bar.results, piece) > 0),
          ).map((piece) => (
            <Key
              key={piece}
              color={PIECE_COLOR[piece]}
              name={m.pieces[piece]}
              value={shown && wholeNumber(pieceOf(shown.results, piece))}
            />
          ))}
          <Key line color={line?.color ?? FIRST_COLOR} name={m.firstMedian} />
        </>
      ) : view === "tokens" ? (
        <>
          {TOKEN_KINDS.map(({ kind, color }) => (
            <Key
              key={kind}
              color={color}
              name={tokenName(m, kind)}
              value={shown && shortNumber(shown.tokens[kind])}
            />
          ))}
          <Key line color={FIRST_COLOR} name={m.cacheRate} />
        </>
      ) : (
        <>
          <Key
            line
            color={FIRST_COLOR}
            name={m.median}
            value={time(shown?.first_response.p50_ms)}
          />
          <Key
            line
            color={WITHIN_95_COLOR}
            name={m.within95}
            value={time(shown?.first_response.p95_ms)}
          />
          <Key name={m.tookMedian} value={time(took)} />
        </>
      )}
    </ul>
  );
}
