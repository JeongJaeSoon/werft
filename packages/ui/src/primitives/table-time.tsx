import { type ComponentProps, type JSX, useSyncExternalStore } from "react";

import { cn } from "../foundations/cn.ts";
import { formatRelativeTime } from "../foundations/format-relative-time.ts";
import {
  formatTableDateTime,
  type TimestampLocale,
  zonedDay,
} from "../foundations/format-timestamp.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";

/** The same calendar the detail screens use, so a row and its page agree. */
const TABLE_TIME_ZONE = "Asia/Seoul";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/*
 * One timer for every table time on the page, so "오늘" turns into "어제" at
 * midnight on a screen left open. It wakes at most an hour apart, so a clock
 * set while the page is open moves the wake-up within the hour.
 */
const dayListeners = new Set<() => void>();
let dayTimer: ReturnType<typeof setTimeout> | undefined;

function wakeAtMidnight(): void {
  const { msIntoDay } = zonedDay(Date.now(), TABLE_TIME_ZONE);
  dayTimer = setTimeout(
    () => {
      for (const listener of dayListeners) listener();
      wakeAtMidnight();
    },
    Math.min(DAY_MS - msIntoDay, HOUR_MS),
  );
}

function subscribeToDay(listener: () => void): () => void {
  dayListeners.add(listener);
  if (dayListeners.size === 1) wakeAtMidnight();
  return () => {
    dayListeners.delete(listener);
    if (dayListeners.size > 0) return;
    clearTimeout(dayTimer);
    dayTimer = undefined;
  };
}

function today(): number {
  return zonedDay(Date.now(), TABLE_TIME_ZONE).day;
}

export interface TableTimeProps
  extends Omit<ComponentProps<"time">, "children" | "dateTime"> {
  /** An ISO string from the API. */
  readonly value: string;
  readonly locale?: TimestampLocale;
  /** The instant "오늘", "어제" and the hover's "N분 전" count from. */
  readonly now?: number | Date;
}

/**
 * A time in a table cell: "오늘 13:52", "어제 17:31" or "12월 9일 09:02" in a
 * focusable <time>, with "N분 전" in a Tooltip on hover and focus. Every
 * table shows its times this way, so no two tables word the same day apart.
 */
export function TableTime({
  value,
  locale = "ko",
  now,
  className,
  ...props
}: TableTimeProps): JSX.Element {
  useSyncExternalStore(subscribeToDay, today, today);
  const at = now ?? Date.now();
  return (
    <Tooltip>
      <TooltipTrigger asChild={true}>
        <time
          data-slot="table-time"
          dateTime={value}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users reach the relative time only through focus
          tabIndex={0}
          className={cn(
            "whitespace-nowrap rounded-sm tabular-nums focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2",
            className,
          )}
          {...props}
        >
          {formatTableDateTime(value, locale, {
            now: at,
            timeZone: TABLE_TIME_ZONE,
          })}
        </time>
      </TooltipTrigger>
      <TooltipContent>
        {formatRelativeTime(value, locale, at, { tableForm: true })}
      </TooltipContent>
    </Tooltip>
  );
}
