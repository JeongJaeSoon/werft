import { type ComponentProps, type JSX, useSyncExternalStore } from "react";

import { cn } from "../foundations/cn.ts";
import { formatRelativeTime } from "../foundations/format-relative-time.ts";
import {
  formatClockTime,
  formatDay,
  formatTableDateTime,
  readerTimeZone,
  type TimestampLocale,
  zonedDay,
} from "../foundations/format-timestamp.ts";
import { TableHead, TableRow } from "./table.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";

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
  const { msIntoDay } = zonedDay(Date.now(), readerTimeZone());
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
  return zonedDay(Date.now(), readerTimeZone()).day;
}

export interface TableTimeProps
  extends Omit<ComponentProps<"time">, "children" | "dateTime"> {
  /** An ISO string from the API. */
  readonly value: string;
  readonly locale?: TimestampLocale;
  /** The instant "오늘", "어제" and the hover's "N분 전" count from. */
  readonly now?: number | Date;
  /** Before yesterday the cell shows the date alone, and its Tooltip the clock too. */
  readonly dateAlone?: boolean | undefined;
  /** The clock alone, under a heading that says the day (TableDay); the Tooltip has both. */
  readonly clockAlone?: boolean | undefined;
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
  dateAlone,
  clockAlone = false,
  className,
  ...props
}: TableTimeProps): JSX.Element {
  useSyncExternalStore(subscribeToDay, today, today);
  const at = now ?? Date.now();
  const shown = clockAlone
    ? formatClockTime(value, locale)
    : formatTableDateTime(value, locale, { now: at, dateAlone });
  const full = formatTableDateTime(value, locale, { now: at });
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
          {shown}
        </time>
      </TooltipTrigger>
      <TooltipContent>
        {shown === full
          ? formatRelativeTime(value, locale, at, { tableForm: true })
          : full}
      </TooltipContent>
    </Tooltip>
  );
}

export interface TableDayProps {
  /** A time of that day, an ISO string from the API. */
  readonly value: string;
  readonly locale?: TimestampLocale;
  /** How many columns the table has. */
  readonly columns: number;
}

/**
 * The row that heads one day's rows, in a TableBody of their own: "오늘",
 * "어제" or "12월 9일". The rows under it say the clock alone.
 */
export function TableDay({
  value,
  locale = "ko",
  columns,
}: TableDayProps): JSX.Element {
  useSyncExternalStore(subscribeToDay, today, today);
  return (
    <TableRow data-slot="table-day">
      <TableHead
        scope="rowgroup"
        colSpan={columns}
        className="pt-3 as-rows:h-auto as-rows:border-0 as-rows:pt-0 as-rows:first:pl-0"
      >
        {formatDay(value, locale)}
      </TableHead>
    </TableRow>
  );
}
