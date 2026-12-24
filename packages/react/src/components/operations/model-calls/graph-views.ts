import type {
  ModelCallBusyResponse,
  ModelCallSummaryResponse,
} from "@werft-ai/contracts";

import type { Locale } from "../../../messages/index.ts";
import {
  addCounts,
  addTokens,
  type CallBucket,
  type CallTokens,
  cacheShare,
  callsOf,
  failedOf,
  PIECES,
  pieceOf,
  type ResultCounts,
} from "./figures.ts";
import {
  clock,
  intervalWords,
  percent,
  seconds,
  shortDate,
  shortNumber,
  wholeNumber,
} from "./format.ts";
import type { BarPart } from "./graph-shape.ts";
import { FIRST_COLOR, PIECE_COLOR } from "./marks.tsx";
import type { CallsView, ModelCallsMessages } from "./messages.ts";

/** A part of the period, in milliseconds. */
export interface CallRange {
  readonly from: number;
  readonly to: number;
}

/** The figures of one bar, or of all that are picked. */
export interface CallFigures {
  readonly results: ResultCounts;
  readonly tokens: CallTokens;
  readonly first_response: CallBucket["first_response"];
}

export interface CallBar extends CallFigures, CallRange {}

/** The bars of a whole period: each lasts up to the next, all of them as long. */
export function barsOf(buckets: readonly CallBucket[]): CallBar[] {
  const starts = buckets.map(({ since }) => Date.parse(since));
  const [first = 0, second = first] = starts;
  return buckets.map((bucket, index) => {
    const from = starts[index] ?? first;
    return { ...bucket, from, to: from + second - first };
  });
}

/** What a summary comes to, of all its bars or of the part it was asked for. */
export const figuresOf = ({
  buckets,
  first_response,
}: Pick<
  ModelCallSummaryResponse,
  "buckets" | "first_response"
>): CallFigures => ({
  results: addCounts(buckets.map(({ results }) => results)),
  tokens: addTokens(buckets.map(({ tokens }) => tokens)),
  first_response,
});

/** A model that was busy, cut to the period it is drawn in. */
export interface CallSpell extends CallRange {
  readonly model: string;
  readonly connections: readonly string[];
  readonly calls: number;
  readonly failed: number;
  readonly otherCalls: number;
  readonly otherFailed: number;
  readonly lastFailedAt: number;
  readonly succeededSince: number;
}

export function spellsOf(
  spells: ModelCallBusyResponse["spells"],
  period: CallRange,
): CallSpell[] {
  return spells
    .map((spell) => ({
      from: Math.max(Date.parse(spell.since), period.from),
      to: Math.min(Date.parse(spell.until), period.to),
      model: spell.model,
      connections: spell.connection_ids,
      calls: spell.call_count,
      failed: spell.failed_count,
      otherCalls: spell.other_call_count,
      otherFailed: spell.other_failed_count,
      lastFailedAt: Date.parse(spell.last_failed_at),
      succeededSince: spell.succeeded_since,
    }))
    .filter(({ from, to }) => from < to);
}

export const isRange = (range: CallRange | undefined, other: CallRange) =>
  range?.from === other.from && range.to === other.to;

interface Line {
  readonly color: string;
  readonly dashed?: boolean;
  /** On the right scale, except in a view with no bars; null breaks it. */
  readonly of: (figures: CallFigures) => number | null;
}

interface View {
  readonly bars: (figures: CallFigures) => BarPart[];
  readonly lines: readonly Line[];
  /** What the lines are told in. */
  readonly unit: "seconds" | "percent";
}

const inSeconds = (ms: number | null) => (ms === null ? null : ms / 1_000);

export const TOKEN_KINDS = [
  { kind: "cache_read", color: "var(--werft-color-series-1)" },
  { kind: "input", color: "var(--werft-color-series-2)" },
  { kind: "cache_creation", color: "var(--werft-color-series-3)" },
  { kind: "output", color: "var(--werft-color-series-4)" },
] as const satisfies readonly { kind: keyof CallTokens; color: string }[];

export const tokenName = (m: ModelCallsMessages, kind: keyof CallTokens) =>
  ({
    cache_read: m.cacheRead,
    input: m.input,
    cache_creation: m.cacheWrite,
    output: m.output,
  })[kind];

export const WITHIN_95_COLOR = "var(--werft-color-series-rest)";

const MEDIAN: Line = {
  color: FIRST_COLOR,
  of: ({ first_response }) => inSeconds(first_response.p50_ms),
};

export const GRAPH_VIEWS: Readonly<Record<CallsView, View>> = {
  calls: {
    bars: ({ results }) =>
      PIECES.map((piece) => ({
        value: pieceOf(results, piece),
        color: PIECE_COLOR[piece],
      })),
    lines: [MEDIAN],
    unit: "seconds",
  },
  tokens: {
    bars: ({ tokens }) =>
      TOKEN_KINDS.map(({ kind, color }) => ({ value: tokens[kind], color })),
    lines: [
      {
        color: FIRST_COLOR,
        of: ({ tokens }) => {
          const share = cacheShare(tokens);
          return share === null ? null : share * 100;
        },
      },
    ],
    unit: "percent",
  },
  speed: {
    bars: () => [],
    lines: [
      {
        color: WITHIN_95_COLOR,
        dashed: true,
        of: ({ first_response }) => inSeconds(first_response.p95_ms),
      },
      MEDIAN,
    ],
    unit: "seconds",
  },
};

/** What a view tells of one bar, in words: its tooltip and its table row. */
export function wordsOf(
  view: CallsView,
  figures: CallFigures,
  m: ModelCallsMessages,
  locale: Locale,
): [name: string, value: string][] {
  const { results, tokens, first_response } = figures;
  if (view === "tokens") {
    return [
      ...TOKEN_KINDS.map(({ kind }): [string, string] => [
        tokenName(m, kind),
        shortNumber(tokens[kind]),
      ]),
      [m.cacheRate, percent(cacheShare(tokens))],
    ];
  }
  if (view === "speed") {
    return [
      [m.median, seconds(first_response.p50_ms, locale)],
      [m.within95, seconds(first_response.p95_ms, locale)],
      [m.title, m.calls(wholeNumber(callsOf(results)))],
    ];
  }
  const count = (value: number) => m.calls(wholeNumber(value));
  return [
    [m.succeeded, count(results.succeeded ?? 0)],
    [m.failed, count(failedOf(results))],
    [m.pieces.other, count(pieceOf(results, "other"))],
    [m.firstMedian, seconds(first_response.p50_ms, locale)],
  ];
}

const HOUR = 3_600_000;

/** Which bars have their time under them, and how it is written. */
export function axisLabels(
  bars: readonly CallBar[],
  small: boolean,
): { index: number; text: string; start: boolean }[] {
  const size = (bars[0]?.to ?? 0) - (bars[0]?.from ?? 0);
  const byDay = size >= 6 * HOUR;
  // Bars of six hours name the day they begin; other bars name themselves.
  const start = byDay && size < 24 * HOUR;
  const every =
    bars.length === 12
      ? small
        ? 3
        : 2
      : small
        ? bars.length === 30
          ? 7
          : size === HOUR
            ? 6
            : 8
        : bars.length === 30 || size === HOUR
          ? 3
          : 4;
  return bars.flatMap((bar, index) =>
    index % every === 0
      ? [{ index, text: byDay ? shortDate(bar.from) : clock(bar.from), start }]
      : [],
  );
}

export function spellWords(
  spell: CallSpell,
  now: number,
  m: ModelCallsMessages,
  locale: Locale,
) {
  const { connections } = spell;
  const [first = ""] = connections;
  const all =
    connections.length > 3
      ? `${connections.slice(0, 3).join(", ")} ${m.andMore(connections.length - 3)}`
      : connections.join(", ");
  return {
    who:
      connections.length > 1 ? m.connectionsCount(connections.length) : first,
    all,
    when: intervalWords(spell.from, spell.to, now, locale),
  };
}
