import { cn, Text } from "@werft-ai/ui";
import { type JSX, type ReactNode, useId } from "react";

/**
 * The first big time chart of a usage tab (cost, tool calls, budget) is the
 * one card that switches between its chart and its table, and the seats card
 * switches between its spans; every other card has one view and no switch.
 */
export type UsageViewCardId = "cost" | "toolCalls" | "budget" | "seats";

export type UsageCardId =
  | UsageViewCardId
  | "initiator"
  | "outcomes"
  | "review"
  | "topSessions"
  | "sessionLimits"
  | "budgets"
  | "seatTime"
  | "line"
  | "seatSessions"
  | "storage"
  | "agentsNow"
  | "tools";

type UsageCardViews =
  | { readonly card: UsageViewCardId; readonly views?: ReactNode | undefined }
  | {
      readonly card: Exclude<UsageCardId, UsageViewCardId>;
      readonly views?: undefined;
    };

export type UsageCardProps = UsageCardViews & {
  readonly title: ReactNode;
  /** At the end of the title's line: a count of what the card found. */
  readonly aside?: ReactNode | undefined;
  /** One meta line under the title. */
  readonly description?: ReactNode | undefined;
  /** Laid edge to edge: a table pads its own rows, other content `px-4`. */
  readonly children: ReactNode;
  /** One meta line under the content. */
  readonly note?: ReactNode | undefined;
  readonly className?: string | undefined;
};

// A usage card's table, its column heads and rows answer to the mockup's
// slot names, the ones scripts/verify/design-compare.mjs reads.
export const TABLE_SLOT = { "data-slot": "table" } as const;
export const HEAD_SLOT = { "data-slot": "table-head" } as const;
export const ROW_SLOT = { "data-slot": "table-row" } as const;

/** One card of the usage grid, its title inside the frame. */
export function UsageCard({
  card,
  views,
  title,
  aside,
  description,
  children,
  note,
  className,
}: UsageCardProps): JSX.Element {
  const titleId = useId();
  return (
    <section
      // The mockup's card name; layout checks find cards by it.
      data-slot="card"
      data-card={card}
      aria-labelledby={titleId}
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-2 rounded-card bg-card py-4 text-card-foreground shadow-card",
        // A table's first column starts under the title, its lines at the
        // card's edge. A stacked phone row has no cell padding, so its table
        // takes the inset.
        "[--werft-table-line-inset:--spacing(0)] [--werft-table-padding-x:var(--werft-space-4)] [--werft-table-row-radius:--spacing(0)] max-md:[&_[data-stack]]:px-4 md:[&_[data-slot=table-container]]:mx-0",
        className,
      )}
    >
      <div
        className={cn(
          "flex items-start justify-between gap-3 px-4",
          // The views' control is 32px; a title alone keeps its own height.
          views && "min-h-8",
        )}
      >
        {/* The mockup's 28px title row, the title centred in it. A level-2
            heading: the page's title is the level above. */}
        <div className="flex min-h-7 min-w-0 flex-col justify-center gap-1">
          <h2 id={titleId} className="m-0 font-semibold text-control leading-5">
            {title}
          </h2>
          {description ? (
            <p className="m-0 text-caption text-subtle-foreground leading-normal">
              {description}
            </p>
          ) : null}
        </div>
        {aside ? (
          <div className="flex min-h-7 flex-none items-center">{aside}</div>
        ) : null}
        {views ? (
          <div data-views="" className="flex flex-none">
            {views}
          </div>
        ) : null}
      </div>
      {children}
      {note ? (
        <Text as="p" variant="meta" className="m-0 px-4">
          {note}
        </Text>
      ) : null}
    </section>
  );
}

// Container query widths cannot be built, so each span is a class Tailwind sees.
const SPAN = {
  4: "@4xl/usage:col-span-4",
  5: "@4xl/usage:col-span-5",
  6: "@4xl/usage:col-span-6",
  7: "@4xl/usage:col-span-7",
  8: "@4xl/usage:col-span-8",
  12: "@4xl/usage:col-span-12",
} as const;

/** Twelve columns once the tab is wide enough, one card a row below that. */
export function UsageGrid({
  children,
}: {
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <div className="@container/usage min-w-0">
      <div className="grid grid-cols-1 gap-4 @4xl/usage:grid-cols-12">
        {children}
      </div>
    </div>
  );
}

/**
 * A grid cell; one whose card renders nothing takes no row. `tall` spans two
 * rows, so two short cards stack beside one long one.
 */
export function UsageCell({
  span,
  tall = false,
  children,
}: {
  readonly span: keyof typeof SPAN;
  readonly tall?: boolean | undefined;
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col empty:hidden *:flex-1",
        SPAN[span],
        tall && "@4xl/usage:row-span-2",
      )}
    >
      {children}
    </div>
  );
}
