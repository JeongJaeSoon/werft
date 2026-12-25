import { createContext, useContext } from "react";
import { formatRelativeTime } from "./format-relative-time.ts";
import {
  formatTableDateTime,
  type TimestampLocale,
} from "./format-timestamp.ts";

/** "12분 전" (`relative`) or "12월 16일 14:20" (`absolute`). */
export type TimeDisplay = "relative" | "absolute";

const TimeDisplayContext = createContext<TimeDisplay>("relative");

/** Sets how every `RelativeTime` below it reads. Without one they are relative. */
export const TimeDisplayProvider = TimeDisplayContext.Provider;

/**
 * Formats a past time the way the reader chose, for a place that cannot hold
 * a `RelativeTime`, such as the inside of a link. `tableForm` words an older
 * day as a table cell does ("12월 9일").
 */
export function useTimeFormat(): (
  value: string | Date,
  locale: TimestampLocale,
  now?: number | Date,
  options?: { readonly tableForm?: boolean | undefined },
) => string {
  const display = useContext(TimeDisplayContext);
  return (value, locale, now = Date.now(), options) =>
    display === "absolute"
      ? formatTableDateTime(value, locale, { now })
      : formatRelativeTime(value, locale, now, options);
}
