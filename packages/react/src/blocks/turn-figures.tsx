import type { TurnContext, TurnSummary, TurnTiming } from "@werft-ai/contracts";
import { cn, Meter, Text } from "@werft-ai/ui";
import type { CSSProperties } from "react";
import type { ModuleMessageKey } from "../messages/index.ts";
import { useBlockText } from "./text.ts";

type Locale = ReturnType<typeof useBlockText>["locale"];

/**
 * How full the context is against where the engine summarizes on its own.
 * The engine's own compaction window is the whole: it can be smaller than
 * the model's window, and the summary starts there, not at the model's end.
 */
export function contextGauge(context: TurnContext) {
  const max = context.compaction?.max_tokens ?? context.window;
  const threshold = context.compaction?.threshold_tokens ?? null;
  const warnAt =
    threshold !== null ? threshold * 0.9 : max !== null ? max * 0.85 : null;
  return {
    tokens: context.tokens,
    max,
    percent: max === null ? null : Math.round((context.tokens / max) * 100),
    warn: warnAt !== null && context.tokens >= warnAt,
  };
}

/**
 * The context the session held after its last ended turn: null when that
 * turn did not report one (no call of its own, or from before it was
 * recorded), undefined before any turn ended.
 */
export function latestContext(
  turns: readonly TurnSummary[] | undefined,
): TurnContext | null | undefined {
  const last = (turns ?? [])
    .filter((turn) => turn.ended_at !== null && turn.status !== "cancelled")
    .at(-1);
  // A server from before the field sends none.
  return last === undefined ? undefined : (last.context ?? null);
}

/** "980", "124k", "1.2M". */
export function formatTokenCount(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 999_500) return `${Math.round(tokens / 1000)}k`;
  return `${Number((tokens / 1_000_000).toFixed(1))}M`;
}

const SPAN_WORDS: Record<
  Locale,
  {
    readonly under: (limit: string) => string;
    readonly seconds: (s: number | string) => string;
    readonly minutes: (m: number, s: number) => string;
    readonly hours: (h: number, m: number, s: number) => string;
  }
> = {
  ko: {
    under: (limit) => `${limit}초 미만`,
    seconds: (s) => `${s}초`,
    minutes: (m, s) => (s === 0 ? `${m}분` : `${m}분 ${s}초`),
    hours: (h, m, s) =>
      [`${h}시간`, m === 0 ? null : `${m}분`, s === 0 ? null : `${s}초`]
        .filter((part) => part !== null)
        .join(" "),
  },
  en: {
    under: (limit) => `<${limit} s`,
    seconds: (s) => `${s} s`,
    minutes: (m, s) => (s === 0 ? `${m} min` : `${m} min ${s} s`),
    hours: (h, m, s) =>
      [`${h} h`, m === 0 ? null : `${m} min`, s === 0 ? null : `${s} s`]
        .filter((part) => part !== null)
        .join(" "),
  },
  ja: {
    under: (limit) => `${limit}秒未満`,
    seconds: (s) => `${s}秒`,
    minutes: (m, s) => (s === 0 ? `${m}分` : `${m}分${s}秒`),
    hours: (h, m, s) =>
      [`${h}時間`, m === 0 ? null : `${m}分`, s === 0 ? null : `${s}秒`]
        .filter((part) => part !== null)
        .join(""),
  },
};

/**
 * Seconds in words: "14초", "2분 14초", "1시간 5분 3초", or with tenths "0.5초".
 * Time that rounds to nothing reads "1초 미만" ("0.1초 미만" with tenths), so
 * it is not taken for none.
 */
export function formatSpan(
  seconds: number,
  locale: Locale,
  tookTime = false,
  tenths = false,
): string {
  const words = SPAN_WORDS[locale];
  if (seconds === 0 && tookTime) return words.under(tenths ? "0.1" : "1");
  if (tenths) return words.seconds(seconds.toFixed(1));
  if (seconds < 60) return words.seconds(seconds);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return words.minutes(minutes, seconds % 60);
  return words.hours(Math.floor(minutes / 60), minutes % 60, seconds % 60);
}

const TIMING_PARTS = [
  { field: "queued_ms", key: "session.timing.queued", tone: "neutral" },
  { field: "startup_ms", key: "session.timing.startup", tone: "violet" },
  { field: "model_ms", key: "session.timing.model", tone: "progress" },
  { field: "tool_ms", key: "session.timing.tool", tone: "teal" },
  {
    field: "approval_wait_ms",
    key: "session.timing.approvalWait",
    tone: "caution",
  },
  { field: "finishing_ms", key: "session.timing.finishing", tone: "positive" },
] as const satisfies ReadonlyArray<{
  field: Exclude<keyof TurnTiming, "total_ms">;
  key: ModuleMessageKey;
  tone: string;
}>;

const toTenths = (ms: number) => Math.round(ms / 100) / 10;

/**
 * The turn's known parts in order, with the longest of them and the total.
 * In a turn that reads under 10 seconds the parts and the total read in
 * tenths, each its own value: made to add up, equal parts would read apart.
 * From there on each part reads in whole seconds that add up to the total
 * read the same way: rounded one by one they could read a second or two off
 * it, so the seconds the rounding leaves go to the parts that lost the most.
 */
export function timingParts(timing: TurnTiming) {
  const known = TIMING_PARTS.flatMap((part) => {
    const ms = timing[part.field];
    return ms === null ? [] : [{ ...part, ms }];
  });
  // Counted in whole milliseconds: seconds added up in floating point can fall
  // just under a half the total rounds up from.
  const exact = known.map((part) => Math.max(0, part.ms));
  const sum = exact.reduce((total, ms) => total + ms, 0);
  const floored = exact.reduce((total, ms) => total + Math.floor(ms / 1000), 0);
  // The sort is stable, so of equal rests the earlier part comes first.
  const raised = new Set(
    exact
      .map((ms, index) => ({ index, rest: ms % 1000 }))
      .sort((a, b) => b.rest - a.rest)
      .slice(0, Math.round(sum / 1000) - floored)
      .map(({ index }) => index),
  );
  const totalMs = Math.max(0, timing.total_ms ?? sum);
  // Judged by what would be shown, so no total reads "10.0".
  const tenths = toTenths(totalMs) < 10;
  const parts = known.map((part, index) => ({
    ...part,
    seconds: tenths
      ? toTenths(Math.max(0, part.ms))
      : Math.floor(Math.max(0, part.ms) / 1000) + (raised.has(index) ? 1 : 0),
  }));
  const longest = parts.reduce<(typeof parts)[number] | undefined>(
    (best, part) => (best === undefined || part.ms > best.ms ? part : best),
    undefined,
  );
  return {
    parts,
    longest,
    tenths,
    total: {
      ms: totalMs,
      seconds: tenths ? toTenths(totalMs) : Math.round(totalMs / 1000),
    },
  };
}

/**
 * The head's context line: how full the session's context is against where
 * the engine summarizes, with a warning as it nears that point.
 */
export function SessionContextMeter({
  turns,
}: {
  readonly turns: readonly TurnSummary[] | undefined;
}) {
  const { t } = useBlockText();
  const context = latestContext(turns);
  if (context === undefined) return null;
  const label = t("session.context.label");
  if (context === null) {
    return (
      <Text variant="meta" data-slot="session-context" className="m-0">
        {label}: {t("session.context.unknown")}
      </Text>
    );
  }
  const gauge = contextGauge(context);
  const tokens = formatTokenCount(gauge.tokens);
  const figure =
    gauge.max === null || gauge.percent === null
      ? t("session.context.tokens", { tokens })
      : t("session.context.usage", {
          percent: gauge.percent,
          tokens,
          max: formatTokenCount(gauge.max),
        });
  return (
    <div
      data-slot="session-context"
      className="flex min-w-0 flex-wrap items-center gap-x-[var(--werft-space-2)] gap-y-[var(--werft-space-1)] text-caption text-muted-foreground"
    >
      <span>{label}</span>
      {gauge.max === null ? null : (
        <Meter
          value={gauge.tokens}
          max={gauge.max}
          label={label}
          aria-valuetext={figure}
          tone={gauge.warn ? "caution" : undefined}
          className="w-24 shrink-0"
        />
      )}
      <span className="tabular-nums">{figure}</span>
      {gauge.warn ? (
        <span className="text-(color:--werft-tone-caution-fg)">
          {t("session.context.warn")}
        </span>
      ) : null}
    </div>
  );
}

/**
 * An ended turn's size and where its time went: the context it left, whether
 * it summarized the conversation's earlier part, and its parts as one bar.
 */
export function TurnFigures({ turn }: { readonly turn: TurnSummary }) {
  const { t } = useBlockText();
  if (turn.ended_at === null) return null;
  const context = turn.context ?? null;
  const timing = turn.timing ?? null;
  if (context === null && timing === null) {
    return (
      <Text variant="meta" className="m-0">
        {t("session.turn.noRecord")}
      </Text>
    );
  }
  const size =
    context === null
      ? t("session.turn.tokensUnknown")
      : [
          t("session.turn.tokens", {
            tokens: formatTokenCount(context.tokens),
          }),
          context.compacted_from_tokens === null
            ? null
            : t("session.turn.summarized"),
        ]
          .filter((part) => part !== null)
          .join(" · ");
  return (
    <>
      <Text variant="meta" className="m-0 tabular-nums">
        {size}
      </Text>
      {timing === null ? (
        <Text variant="meta" className="m-0">
          {t("session.timing.label")}: {t("session.turn.noRecord")}
        </Text>
      ) : (
        <TimingBar timing={timing} />
      )}
    </>
  );
}

function TimingBar({ timing }: { readonly timing: TurnTiming }) {
  const { t, locale } = useBlockText();
  const { parts, longest, tenths, total } = timingParts(timing);
  const summary = [
    t("session.timing.total", {
      total: formatSpan(total.seconds, locale, total.ms > 0, tenths),
    }),
    longest === undefined || longest.ms <= 0
      ? null
      : t("session.timing.longest", {
          part: t(longest.key),
          duration: formatSpan(longest.seconds, locale, true, tenths),
        }),
  ]
    .filter((part) => part !== null)
    .join(" · ");
  return (
    <div className="flex min-w-0 flex-col gap-[var(--werft-space-1)]">
      {/* The list below says the same in words. */}
      <div
        aria-hidden="true"
        data-slot="turn-timing-bar"
        className="flex h-2 w-full max-w-80 overflow-hidden rounded-full bg-chart-track"
      >
        {total.ms > 0
          ? parts
              .filter((part) => part.ms > 0)
              .map((part) => (
                <span
                  key={part.field}
                  data-part={part.field}
                  className={cn("h-full w-(--part-share)", SEGMENT[part.tone])}
                  style={
                    {
                      "--part-share": `${(part.ms / total.ms) * 100}%`,
                    } as CSSProperties
                  }
                />
              ))
          : null}
      </div>
      <Text variant="meta" className="m-0 tabular-nums">
        {summary}
      </Text>
      <ul
        aria-label={t("session.timing.label")}
        className="m-0 flex list-none flex-wrap gap-x-[var(--werft-space-3)] gap-y-[var(--werft-space-1)] p-0 text-caption text-muted-foreground tabular-nums"
      >
        {parts.map((part) => (
          <li key={part.field} className="inline-flex items-center gap-1">
            <span
              aria-hidden="true"
              className={cn("size-2 shrink-0 rounded-full", SEGMENT[part.tone])}
            />
            {t(part.key)}{" "}
            {formatSpan(part.seconds, locale, part.ms > 0, tenths)}
          </li>
        ))}
      </ul>
    </div>
  );
}

const SEGMENT: Record<(typeof TIMING_PARTS)[number]["tone"], string> = {
  neutral: "bg-(color:--werft-tone-neutral-fg)",
  violet: "bg-(color:--werft-tone-violet-fg)",
  progress: "bg-(color:--werft-tone-progress-fg)",
  teal: "bg-(color:--werft-tone-teal-fg)",
  caution: "bg-(color:--werft-tone-caution-fg)",
  positive: "bg-(color:--werft-tone-positive-fg)",
};
