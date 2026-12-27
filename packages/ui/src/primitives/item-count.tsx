import { CircleX } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../foundations/cn.ts";

/**
 * What a count asks of the reader. `attention` (someone has to answer) and
 * `danger` (something failed) turn a count above 0 into a toned badge, in the
 * status dot's colours; `danger` also carries an icon (the one the timeline's
 * error means), so the two differ without colour. At 0, and with no tone, it
 * stays a quiet number.
 */
export type ItemCountTone = "attention" | "danger";

const BADGE: Record<ItemCountTone, string> = {
  attention:
    "border-(color:--werft-tone-attention-border) bg-(color:--werft-tone-attention-bg) text-(color:--werft-tone-attention-fg)",
  danger:
    "border-(color:--werft-tone-danger-border) bg-(color:--werft-tone-danger-bg) text-(color:--werft-tone-danger-fg)",
};

const NEUTRAL =
  "border-(color:--werft-tone-neutral-border) bg-(color:--werft-tone-neutral-bg) text-(color:--werft-tone-neutral-fg)";

export interface ItemCountProps {
  /** A number, or text such as "1,000+" for a count that stopped there. */
  readonly count: number | string | undefined;
  readonly countLabel: ReactNode | undefined;
  readonly tone?: ItemCountTone | undefined;
  /**
   * A 14px pill with 10px figures and no icon, for a count that sits on an
   * icon's corner (the folded sidebar). A count with no tone is a grey pill
   * there: bare figures would read as part of the icon, and 0 draws no pill
   * at all. The tones differ by colour only at this size, so say the tone in
   * `countLabel`. `"tab"` is the same pill at 16px with 4px sides, for the
   * phone tab bar's icons; the folded sidebar's `true` stays 14px.
   */
  readonly compact?: boolean | "tab" | undefined;
}

/**
 * The count after a segment, tab or route tab label. The space keeps the label and
 * the number apart in the accessible name; flex drops it from the layout,
 * and the screen-reader text is out of flow, so the gap before the number is
 * the item's own.
 */
export function ItemCount({
  count,
  countLabel,
  tone,
  compact = false,
}: ItemCountProps): ReactNode {
  const hasLabel = countLabel !== undefined && countLabel !== null;
  // A tone known before its count draws the icon alone (`danger` only), and
  // only with the label to say it: the icon is hidden from screen readers.
  if (count === undefined && (tone === undefined || !hasLabel)) return null;
  const badge =
    tone !== undefined &&
    (count === undefined || typeof count === "string" || count > 0);
  if (compact) {
    return (
      <>
        {" "}
        {/* No pill for nothing: a "0" on an icon is noise. It is still said. */}
        {count === 0 && !hasLabel ? <span className="sr-only">0</span> : null}
        {count === undefined || count === 0 ? null : (
          <span
            data-slot="item-count"
            data-tone={badge ? tone : undefined}
            aria-hidden={hasLabel ? "true" : undefined}
            className={cn(
              compact === "tab"
                ? "inline-grid h-4 min-w-4 place-items-center rounded-full border px-1 font-medium text-[length:var(--werft-text-3xs)] tabular-nums leading-none"
                : "inline-grid h-3.5 min-w-3.5 place-items-center rounded-full border px-0.75 font-medium text-[length:var(--werft-text-3xs)] tabular-nums leading-none",
              badge ? BADGE[tone] : NEUTRAL,
            )}
          >
            {count}
          </span>
        )}
        {hasLabel ? <span className="sr-only">{countLabel}</span> : null}
      </>
    );
  }
  // A 0 tells the eye nothing, so it is only said.
  if (count === 0)
    return (
      <>
        {" "}
        <span className="sr-only">{hasLabel ? countLabel : 0}</span>
      </>
    );
  const Icon = badge && tone === "danger" ? CircleX : undefined;
  // `attention` has no icon, so with no count there is nothing to draw: only
  // the label is said.
  if (badge && tone === "attention" && count === undefined) {
    return (
      <>
        {" "}
        <span className="sr-only">{countLabel}</span>
      </>
    );
  }
  return (
    <>
      {" "}
      <span
        data-slot="item-count"
        data-tone={badge ? tone : undefined}
        aria-hidden={hasLabel ? "true" : undefined}
        className={cn(
          "tabular-nums",
          badge
            ? cn(
                "inline-flex items-center justify-center rounded-full border font-medium text-caption",
                // 18px with a 14px line and a 1px edge each side fits the
                // 32px sidebar row without moving it. The danger pill keeps
                // its icon, 16px high, so the two tones differ without colour.
                tone === "danger"
                  ? cn(
                      "h-4 min-w-4 gap-0.5 leading-[14px]",
                      count === undefined ? "px-px" : "px-1.5",
                    )
                  : "h-4.5 min-w-4.5 px-1.25 leading-none",
                BADGE[tone],
              )
            : "font-normal text-caption text-subtle-foreground",
        )}
      >
        {Icon ? <Icon aria-hidden="true" className="size-3 shrink-0" /> : null}
        {count}
      </span>
      {hasLabel ? <span className="sr-only">{countLabel}</span> : null}
    </>
  );
}
