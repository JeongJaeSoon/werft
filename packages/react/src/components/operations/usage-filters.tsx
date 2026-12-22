import type { UsageSummaryScope } from "@werft-ai/contracts";
import { cn, SegmentedControl, SegmentedControlItem } from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import type { UsageFiltersMessages } from "./messages.ts";
import { useOperationsMessages } from "./use-messages.ts";

export const USAGE_PERIODS = [7, 30, 90] as const;
export type UsagePeriod = (typeof USAGE_PERIODS)[number];

export interface UsageFiltersProps {
  /**
   * The scope picked, for a viewer who may read the whole installation's
   * usage; without it there is no scope choice.
   */
  readonly scope?: UsageSummaryScope | undefined;
  readonly onScopeChange?: ((scope: UsageSummaryScope) => void) | undefined;
  readonly days: UsagePeriod;
  readonly onDaysChange: (days: UsagePeriod) => void;
  /**
   * When the figures below were read, last in the row; the period then sits
   * beside the scope, as in the mockup's toolbar.
   */
  readonly basis?: ReactNode | undefined;
  readonly messages?: Partial<UsageFiltersMessages> | undefined;
}

/** Whose usage and how many UTC days back. */
export function UsageFilters({
  scope,
  onScopeChange,
  days,
  onDaysChange,
  basis,
  messages: override,
}: UsageFiltersProps): JSX.Element {
  const { messages } = useOperationsMessages("usageFilters", override);
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2",
        // The usage grid sits 16px under the mockup's toolbar.
        basis === undefined ? "mb-6" : "mb-4",
      )}
    >
      {scope === undefined ? null : (
        <SegmentedControl
          aria-label={messages.scope}
          size="sm"
          value={scope}
          onValueChange={(value) => onScopeChange?.(value as UsageSummaryScope)}
        >
          <SegmentedControlItem value="me">{messages.me}</SegmentedControlItem>
          <SegmentedControlItem value="installation">
            {messages.installation}
          </SegmentedControlItem>
        </SegmentedControl>
      )}
      <SegmentedControl
        aria-label={messages.period}
        size="sm"
        value={String(days)}
        onValueChange={(value) => onDaysChange(Number(value) as UsagePeriod)}
        className={basis === undefined ? "ml-auto" : undefined}
      >
        {USAGE_PERIODS.map((period) => (
          <SegmentedControlItem key={period} value={String(period)}>
            {messages.days(period)}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      {basis === undefined ? null : (
        // Pushes the note to the row's end; once the row is too narrow the
        // note wraps to the next line's start, as in the mockup's toolbar.
        <span aria-hidden="true" className="grow" />
      )}
      {basis}
    </div>
  );
}
