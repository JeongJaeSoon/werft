import type { UsageSummaryScope } from "@werft-ai/contracts";
import {
  Button,
  cn,
  NativeSelect,
  NativeSelectOption,
  PHONE_QUERY,
  SegmentedControl,
  SegmentedControlItem,
  useMediaQuery,
} from "@werft-ai/ui";
import { SlidersHorizontal } from "lucide-react";
import { type JSX, type ReactNode, useRef, useState } from "react";

import { useWerft } from "../../provider.tsx";
import type { UsageFiltersMessages } from "./messages.ts";
import { USAGE_COST_TREND_MESSAGES } from "./usage-cost-trend-messages.ts";
import { useOperationsMessages } from "./use-messages.ts";

export const USAGE_PERIODS = [7, 30, 90] as const;
/** The usage tab's periods: 1 is the last 24 hours, read an hour at a time. */
export const USAGE_TAB_PERIODS = [1, ...USAGE_PERIODS] as const;
export type UsagePeriod = (typeof USAGE_TAB_PERIODS)[number];

/** What the usage cards divide their figures by. */
export const USAGE_SPLITS = ["agent", "model", "user", "team"] as const;
export type UsageSplit = (typeof USAGE_SPLITS)[number];

export interface UsagePickOption {
  readonly id: string;
  readonly label: string;
}

export interface UsagePickProps {
  readonly label: string;
  /** The first option, which picks nothing. */
  readonly all: string;
  readonly value: string | undefined;
  /** Undefined while loading. */
  readonly options: readonly UsagePickOption[] | undefined;
  readonly onChange: (id: string | undefined) => void;
  /** Names a pick missing from `options`: an address's, or one still loading. */
  readonly unlisted: string;
  readonly className?: string | undefined;
}

/** One filter: everything, or one of `options`. */
export function UsagePick({
  label,
  all,
  value,
  options,
  onChange,
  unlisted,
  className,
}: UsagePickProps): JSX.Element {
  const listed = options ?? [];
  const shown =
    value === undefined || listed.some((option) => option.id === value)
      ? listed
      : [...listed, { id: value, label: unlisted }];
  return (
    <div
      className={`min-w-0 [&>[data-slot=native-select-wrapper]]:w-full ${className ?? ""}`}
    >
      <NativeSelect
        aria-label={label}
        value={value ?? ""}
        onChange={(event) => onChange(event.currentTarget.value || undefined)}
        className="truncate"
      >
        <NativeSelectOption value="">{all}</NativeSelectOption>
        {shown.map((option) => (
          <NativeSelectOption key={option.id} value={option.id}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}

export type UsageFilterPick = Pick<
  UsagePickProps,
  "value" | "options" | "onChange"
>;

export interface UsageFiltersProps {
  /**
   * The scope picked, for a viewer who may read the whole installation's
   * usage; without it there is no scope choice.
   */
  readonly scope?: UsageSummaryScope | undefined;
  readonly onScopeChange?: ((scope: UsageSummaryScope) => void) | undefined;
  readonly days: UsagePeriod;
  readonly onDaysChange: (days: UsagePeriod) => void;
  /** The periods offered; 7, 30 and 90 days by default. */
  readonly periods?: readonly UsagePeriod[] | undefined;
  /** Absent for a viewer who may not list the workspace's teams. */
  readonly team?: UsageFilterPick | undefined;
  readonly agent?: UsageFilterPick | undefined;
  /** Drops the team and agent picks; offered while one is picked. */
  readonly onClear?: (() => void) | undefined;
  readonly split?: UsageSplit | undefined;
  /** Without it there is no split choice. */
  readonly onSplitChange?: ((split: UsageSplit) => void) | undefined;
  /**
   * When the figures below were read, last in the row; the period then sits
   * beside the scope, as in the mockup's toolbar.
   */
  readonly basis?: ReactNode | undefined;
  readonly messages?: Partial<UsageFiltersMessages> | undefined;
}

/** Whose usage, how many UTC days back, and which team or agent. */
export function UsageFilters({
  scope,
  onScopeChange,
  days,
  onDaysChange,
  periods = USAGE_PERIODS,
  team,
  agent,
  onClear,
  split,
  onSplitChange,
  basis,
  messages: override,
}: UsageFiltersProps): JSX.Element {
  const { locale } = useWerft();
  const { messages } = useOperationsMessages("usageFilters", override);
  const picked = team?.value !== undefined || agent?.value !== undefined;
  const picks = useRef<HTMLDivElement>(null);
  // On a phone the period stands alone, and a button opens the rest under it.
  const folds =
    useMediaQuery(PHONE_QUERY, false) && onSplitChange !== undefined;
  const [open, setOpen] = useState(false);
  const shown = !folds || open;
  const nameOf = (pick: UsageFilterPick | undefined, unlisted: string) =>
    pick?.value === undefined
      ? []
      : [
          pick.options?.find((option) => option.id === pick.value)?.label ??
            unlisted,
        ];
  const names = [
    ...nameOf(team, messages.unlistedTeam),
    ...nameOf(agent, messages.unlistedAgent),
  ];
  // How the folded filters are set, where that is not as they start.
  const set = [
    ...(scope === "me" ? [messages.me] : []),
    ...names,
    ...(split === undefined || split === "agent"
      ? []
      : [`${messages.split}: ${messages.splits[split]}`]),
  ];
  // On a phone the picks share a line of their own, half each.
  const pickClass = "flex-1 sm:max-w-48 sm:flex-none";
  const scopePick =
    scope === undefined || !shown ? null : (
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
    );
  return (
    <div
      data-slot="usage-filters"
      className={cn(
        "flex flex-wrap items-center gap-2",
        // The usage grid sits 16px under the mockup's toolbar.
        basis === undefined ? "mb-6" : "mb-4",
      )}
    >
      {folds ? null : scopePick}
      <SegmentedControl
        aria-label={messages.period}
        size="sm"
        value={String(days)}
        onValueChange={(value) => onDaysChange(Number(value) as UsagePeriod)}
        className={
          // One row that shares the line; a wrapping one would stack.
          folds
            ? "min-w-0 flex-1 flex-nowrap *:min-w-0 *:flex-1 *:justify-center"
            : undefined
        }
      >
        {periods.map((period) => (
          <SegmentedControlItem key={period} value={String(period)}>
            {period === 1
              ? USAGE_COST_TREND_MESSAGES[locale].hours24
              : messages.days(period)}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      {folds ? (
        <>
          <Button
            variant="outline"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="flex-none"
          >
            <SlidersHorizontal aria-hidden="true" />
            {messages.filter}
            {names.length > 0 ? (
              <span className="font-normal text-subtle-foreground tabular-nums">
                {names.length}
              </span>
            ) : null}
          </Button>
          {set.length > 0 && !open ? (
            <p className="m-0 basis-full text-description text-muted-foreground">
              {set.join(" · ")}
            </p>
          ) : null}
          {scopePick}
        </>
      ) : null}
      {!shown || (team === undefined && agent === undefined) ? null : (
        <div
          ref={picks}
          data-slot="usage-picks"
          className="flex min-w-0 basis-full gap-2 sm:basis-auto"
        >
          {team === undefined ? null : (
            <UsagePick
              label={messages.team}
              all={messages.allTeams}
              unlisted={messages.unlistedTeam}
              {...team}
              className={pickClass}
            />
          )}
          {agent === undefined ? null : (
            <UsagePick
              label={messages.agent}
              all={messages.allAgents}
              unlisted={messages.unlistedAgent}
              {...agent}
              className={pickClass}
            />
          )}
        </div>
      )}
      {shown && picked && onClear ? (
        <Button
          variant="link"
          size="sm"
          className="px-0 sm:px-2"
          onClick={() => {
            onClear();
            // The button goes with the picks; focus stays in the filters.
            picks.current?.querySelector("select")?.focus();
          }}
        >
          {messages.clear}
        </Button>
      ) : null}
      {onSplitChange === undefined || !shown ? null : (
        <div className="flex items-center gap-2 sm:ml-4">
          {/* The group's own label says it to a screen reader. */}
          <span aria-hidden className="text-caption text-muted-foreground">
            {messages.split}
          </span>
          <SegmentedControl
            aria-label={messages.split}
            value={split ?? "agent"}
            onValueChange={(value) => onSplitChange(value as UsageSplit)}
          >
            {USAGE_SPLITS.map((id) => (
              <SegmentedControlItem key={id} value={id}>
                {messages.splits[id]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
      )}
      {basis === undefined || folds ? null : (
        // Pushes the note to the row's end; once the row is too narrow the
        // note wraps to the next line's start, as in the mockup's toolbar.
        <span aria-hidden="true" className="grow" />
      )}
      {shown ? basis : null}
    </div>
  );
}
