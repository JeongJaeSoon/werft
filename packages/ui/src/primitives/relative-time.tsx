import type { ComponentProps, JSX } from "react";

import { cn } from "../foundations/cn.ts";
import { formatExactTime } from "../foundations/format-relative-time.ts";
import type { TimestampLocale } from "../foundations/format-timestamp.ts";
import { useTimeFormat } from "../foundations/time-display.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";

export interface RelativeTimeProps
  extends Omit<ComponentProps<"time">, "children" | "dateTime"> {
  /** An ISO string from the API, or a Date. */
  readonly value: string | Date;
  readonly locale?: TimestampLocale;
  /** The instant "N분 전" counts from; nothing re-renders as time passes. */
  readonly now?: number | Date;
  /** Words an older day as a table cell does, "12월 9일" rather than "12/9". */
  readonly tableForm?: boolean | undefined;
}

/**
 * "N분 전" in a focusable <time>, with the exact instant in a Tooltip. Under
 * a `TimeDisplayProvider` set to `absolute` it reads "12월 9일 09:02". Font
 * size, colour and alignment come from the caller. For a time whose exact
 * moment is the point, such as an expiry or a log entry, use `TableTime`.
 */
export function RelativeTime({
  value,
  locale = "ko",
  now,
  tableForm,
  className,
  ...props
}: RelativeTimeProps): JSX.Element {
  const format = useTimeFormat();
  const dateTime =
    typeof value === "string"
      ? value
      : Number.isNaN(value.getTime())
        ? undefined
        : value.toISOString();
  return (
    <Tooltip>
      <TooltipTrigger asChild={true}>
        <time
          dateTime={dateTime}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users reach the exact time only through focus
          tabIndex={0}
          className={cn(
            "rounded-sm focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2",
            className,
          )}
          {...props}
        >
          {format(value, locale, now, { tableForm })}
        </time>
      </TooltipTrigger>
      <TooltipContent>{formatExactTime(value, locale)}</TooltipContent>
    </Tooltip>
  );
}
