import type {
  ModelCallListQuery,
  ModelCallSummaryResponse,
} from "@werft-ai/contracts";
import { MODEL_CALL_SORT_VALUES } from "@werft-ai/contracts";
import {
  Button,
  cn,
  Input,
  NativeSelect,
  NativeSelectOption,
  RemoveButton,
  SearchInput,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
} from "@werft-ai/ui";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { type JSX, type ReactNode, useEffect, useRef, useState } from "react";

import {
  type CallConnection,
  type CallPiece,
  type CallWork,
  callsOf,
  failedOf,
  PIECES,
  pieceOf,
} from "./figures.ts";
import { wholeNumber } from "./format.ts";
import {
  AgentMark,
  ConnectionDot,
  colorOf,
  LINK_BUTTON,
  ModelMark,
  PIECE_COLOR,
  ResultMark,
  useCallsMessages,
  WorkMark,
} from "./marks.tsx";
import {
  CALL_FIELDS,
  type CallChip,
  type CallField,
  type CallOption,
  type CallPicks,
  NO_PICKS,
  optionsOf,
  QUICK_RESULTS,
  type QuickPick,
  quickOf,
  toggled,
} from "./picks.ts";

type Filters = ModelCallSummaryResponse["filters"];
export type CallSort = NonNullable<ModelCallListQuery["sort"]>;

/** How many of a filter's values show before the rest is asked for. */
const TOP = 6;
/** With more values than this a filter has a box to find one by name. */
const FIND_FROM = 12;
const SEARCH_DEBOUNCE_MS = 250;

export interface CallFacetsProps {
  /** Undefined while read. */
  readonly filters: Filters | undefined;
  readonly connections: readonly CallConnection[];
  readonly picks: CallPicks;
  readonly onPicksChange: (picks: CallPicks) => void;
}

/** Each kind of value with how many calls it would keep, under the others. */
export function CallFacets({
  filters,
  connections,
  picks,
  onPicksChange,
}: CallFacetsProps): JSX.Element {
  const { m } = useCallsMessages();
  if (filters === undefined) return <FacetBones />;
  const titles: Readonly<Record<CallField, string>> = {
    result: m.result,
    model: m.model,
    agent: m.agent,
    connection: m.connection,
    work: m.work,
  };
  const named: Partial<Record<CallField, readonly unknown[]>> = {
    model: filters.models,
    agent: filters.agents,
    connection: filters.connections,
  };
  return (
    <div className="[&>*+*]:mt-3 [&>*+*]:border-t [&>*+*]:pt-3">
      {CALL_FIELDS.map((field) => {
        const options = optionsOf(field, filters, connections, m);
        return (
          <Facet
            key={field}
            field={field}
            title={titles[field]}
            options={options}
            // Calls of no known value are a second one, though none to pick.
            alone={options.length < 2 && (named[field]?.length ?? 0) < 2}
            connections={connections}
            picked={picks[field]}
            onToggle={(value) =>
              onPicksChange(toggled(picks, field, value as never))
            }
          />
        );
      })}
    </div>
  );
}

function FacetBones() {
  return [5, 4, 4].map((count, group) => (
    <div
      // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity
      key={group}
      className="flex flex-col gap-3.5 pt-2 pb-3"
    >
      {Array.from({ length: count }, (_, index) => index).map((index) => (
        <Skeleton
          key={index}
          decorative
          width={index === 0 ? "34%" : `${90 - index * 9}%`}
          height="calc(var(--spacing) * 3)"
        />
      ))}
    </div>
  ));
}

function Facet({
  field,
  title,
  options,
  alone,
  connections,
  picked,
  onToggle,
}: {
  readonly field: CallField;
  readonly title: string;
  readonly options: readonly CallOption[];
  /** Every call has the one value there is, so picking it narrows nothing. */
  readonly alone: boolean;
  readonly connections: readonly CallConnection[];
  readonly picked: readonly string[];
  readonly onToggle: (value: string) => void;
}) {
  const { m } = useCallsMessages();
  const [all, setAll] = useState(false);
  const [name, setName] = useState("");
  // One picked stays, to be let go again.
  if (options.length === 0 || (alone && picked.length === 0)) return null;
  const wanted = name.trim().toLowerCase();
  const long = options.length > TOP + 1;
  const shown = options.filter(({ value, label }, index) =>
    wanted
      ? label.toLowerCase().includes(wanted)
      : all || !long || index < TOP || picked.includes(value),
  );
  const most = Math.max(1, ...options.map(({ results }) => callsOf(results)));
  const find = m.findName(title);
  return (
    <details open>
      <summary className="flex h-7 list-none max-lg:h-11 items-center justify-between font-medium text-control focus-visible:outline-2 focus-visible:outline-focus-ring [&::-webkit-details-marker]:hidden [details:not([open])>&>svg]:-rotate-90">
        <span>
          {title}
          {picked.length > 0 ? (
            <span className="ml-1.5 font-normal text-caption text-subtle-foreground">
              {m.picked(picked.length)}
            </span>
          ) : null}
        </span>
        <ChevronDown
          aria-hidden="true"
          className="size-3.5 text-subtle-foreground"
        />
      </summary>
      {field === "model" ? (
        <p className="m-0 mb-1 text-caption text-subtle-foreground">
          {m.failedTint}
        </p>
      ) : null}
      {options.length > FIND_FROM ? (
        <Input
          type="search"
          aria-label={find}
          placeholder={find}
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          className="my-1"
        />
      ) : null}
      {shown.length === 0 ? (
        <p className="m-0 text-caption text-subtle-foreground">{m.noName}</p>
      ) : (
        shown.map((option) => (
          <FacetRow
            key={option.value}
            field={field}
            option={option}
            most={most}
            mark={
              <FacetMark
                field={field}
                option={option}
                connections={connections}
              />
            }
            checked={picked.includes(option.value)}
            onToggle={() => onToggle(option.value)}
          />
        ))
      )}
      {long && !wanted ? (
        <button
          type="button"
          className={cn(LINK_BUTTON, "mt-1")}
          onClick={() => setAll(!all)}
        >
          {all
            ? m.showFewer(TOP)
            : m.showMore(wholeNumber(options.length - shown.length))}
        </button>
      ) : null}
    </details>
  );
}

function FacetMark({
  field,
  option,
  connections,
}: {
  readonly field: CallField;
  readonly option: CallOption;
  readonly connections: readonly CallConnection[];
}) {
  switch (field) {
    case "result":
      return (
        <ResultMark result={option.value as CallPicks["result"][number]} />
      );
    case "model":
      return <ModelMark />;
    case "agent":
      return <AgentMark id={option.value} label={option.label} />;
    case "work":
      return <WorkMark work={option.value as CallWork} />;
    case "connection":
      return (
        <ConnectionDot
          state={
            connections.find(
              ({ connection_id }) => connection_id === option.value,
            )?.state ?? "idle"
          }
        />
      );
  }
}

const COUNT_COLOR =
  "color-mix(in srgb, var(--werft-color-foreground) 30%, var(--werft-color-surface))";
/** A bar is a plain count, and the part of it that failed has its colour. */
const plainColor = (piece: CallPiece) =>
  piece === "succeeded" || piece === "other" ? COUNT_COLOR : PIECE_COLOR[piece];

function FacetRow({
  field,
  option: { value, label, results },
  most,
  mark,
  checked,
  onToggle,
}: {
  readonly field: CallField;
  readonly option: CallOption;
  readonly most: number;
  readonly mark: ReactNode;
  readonly checked: boolean;
  readonly onToggle: () => void;
}) {
  const { m } = useCallsMessages();
  const calls = callsOf(results);
  const failed = failedOf(results);
  const parts =
    field === "result"
      ? [{ value: calls, color: colorOf(value as never) }]
      : PIECES.map((piece) => ({
          value: pieceOf(results, piece),
          color: plainColor(piece),
        }));
  return (
    <label
      title={[
        field === "model" ? value : label,
        m.calls(wholeNumber(calls)),
        ...(field !== "result" && failed > 0
          ? [m.failedCount(wholeNumber(failed))]
          : []),
      ].join(" · ")}
      className={cn(
        "grid cursor-pointer grid-cols-[--spacing(5)_minmax(0,1fr)_max-content] items-center gap-x-2 gap-y-1 py-1.5 text-caption hover:bg-hover has-focus-visible:outline-2 has-focus-visible:outline-focus-ring has-focus-visible:-outline-offset-2 max-xl:py-2.5 max-xl:text-control",
        checked && "bg-active font-medium",
        calls === 0 && "text-subtle-foreground",
      )}
    >
      <input
        type="checkbox"
        className="sr-only"
        checked={checked}
        onChange={onToggle}
      />
      <span
        className={cn("grid size-5 place-items-center", !calls && "opacity-50")}
      >
        {mark}
      </span>
      <span className={cn("truncate", field === "model" && "font-mono")}>
        {label}
      </span>
      <span className="text-muted-foreground tabular-nums">
        {wholeNumber(calls)}
      </span>
      {calls > 0 ? (
        <span
          aria-hidden="true"
          className="col-start-2 -col-end-1 flex h-1 gap-px overflow-hidden rounded-full bg-chart-track"
        >
          {parts
            .filter((part) => part.value > 0)
            .map((part, index) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: two parts may share a colour
                key={index}
                className="flex-none"
                style={{
                  width: `${Math.max(1.5, (part.value / most) * 100)}%`,
                  background: part.color,
                }}
              />
            ))}
        </span>
      ) : null}
    </label>
  );
}

export interface CallToolsProps {
  readonly picks: CallPicks;
  readonly onPicksChange: (picks: CallPicks) => void;
  /** Undefined while read. */
  readonly filters: Filters | undefined;
  readonly sort: CallSort;
  readonly onSortChange: (sort: CallSort) => void;
  readonly filtersOpen: boolean;
  readonly onFiltersToggle: () => void;
  /** A number is being looked for, whatever the filters are. */
  readonly byNumber: boolean;
  /** Opens the one call the number typed names. */
  readonly onSearchEnter: (text: string) => void;
}

/** Over the list: the search, the quick picks and the order. */
export function CallTools({
  picks,
  onPicksChange,
  filters,
  sort,
  onSortChange,
  filtersOpen,
  onFiltersToggle,
  byNumber,
  onSearchEnter,
}: CallToolsProps): JSX.Element {
  const { m } = useCallsMessages();
  const fieldsPicked = CALL_FIELDS.reduce(
    (sum, field) => sum + picks[field].length,
    0,
  );
  const counts: Readonly<Record<QuickPick, number | undefined>> = {
    all: filters && callsOf(filters.results),
    succeeded: filters && (filters.results.succeeded ?? 0),
    failed: filters && failedOf(filters.results),
  };
  const words = { all: m.all, succeeded: m.succeeded, failed: m.failed };
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      {/* As wide as the filters under it, so the search starts where the list does. */}
      <div className={cn("max-md:w-full", filtersOpen && "xl:mr-4 xl:w-52")}>
        <Button
          type="button"
          variant="outline"
          aria-expanded={filtersOpen}
          onClick={onFiltersToggle}
          className="max-md:w-full"
        >
          <SlidersHorizontal aria-hidden="true" />
          {m.filter}
          {fieldsPicked > 0 ? (
            <span className="font-normal text-subtle-foreground tabular-nums">
              {fieldsPicked}
            </span>
          ) : null}
        </Button>
      </div>
      <CallSearch
        text={picks.text}
        onTextChange={(text) => onPicksChange({ ...picks, text })}
        onEnter={onSearchEnter}
      />
      <div
        inert={byNumber}
        className={cn(
          "flex flex-wrap items-center gap-2 max-md:w-full",
          byNumber && "opacity-40",
        )}
      >
        <SegmentedControl
          aria-label={m.result}
          value={quickOf(picks.result) ?? ""}
          onValueChange={(quick) =>
            onPicksChange({
              ...picks,
              result: QUICK_RESULTS[quick as QuickPick],
            })
          }
          className="max-md:w-full max-md:*:flex-1 max-md:*:justify-center"
        >
          {(Object.keys(QUICK_RESULTS) as QuickPick[]).map((quick) => {
            const count = counts[quick];
            return (
              <SegmentedControlItem
                key={quick}
                value={quick}
                count={count === undefined ? undefined : wholeNumber(count)}
              >
                {words[quick]}
              </SegmentedControlItem>
            );
          })}
        </SegmentedControl>
        <Button
          type="button"
          variant="outline"
          aria-pressed={picks.slow}
          className="font-normal aria-pressed:bg-active aria-pressed:font-medium max-md:flex-1"
          onClick={() => onPicksChange({ ...picks, slow: !picks.slow })}
        >
          {m.slow}
          <span className="font-normal text-subtle-foreground tabular-nums">
            {filters === undefined ? null : wholeNumber(filters.slow)}
          </span>
        </Button>
        <div className="max-md:flex-1 max-md:*:w-full">
          <NativeSelect
            aria-label={m.sort}
            value={sort}
            onChange={(event) =>
              onSortChange(event.currentTarget.value as CallSort)
            }
          >
            {MODEL_CALL_SORT_VALUES.map((by) => (
              <NativeSelectOption key={by} value={by}>
                {m.sorts[by]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>
    </div>
  );
}

/** What is picked, each with its way out: it counts for all the tab shows. */
export function CallChips({
  chips,
  onPicksChange,
}: {
  readonly chips: readonly CallChip[];
  readonly onPicksChange: (picks: CallPicks) => void;
}): JSX.Element | null {
  const { m } = useCallsMessages();
  if (chips.length === 0) return null;
  return (
    <ul
      data-slot="call-chips"
      className="m-0 flex w-full list-none flex-wrap items-center gap-2 p-0"
    >
      {chips.map(({ key, label, without }) => (
        <li
          key={key}
          className="inline-flex h-7 max-w-full items-center gap-1 rounded-control border bg-card pr-1 pl-2 text-control"
        >
          <span className="truncate">{label}</span>
          <RemoveButton
            aria-label={m.remove(label)}
            onClick={() => onPicksChange(without)}
          />
        </li>
      ))}
      <li>
        <button
          type="button"
          className={LINK_BUTTON}
          onClick={() => onPicksChange(NO_PICKS)}
        >
          {m.clear}
        </button>
      </li>
    </ul>
  );
}

function CallSearch({
  text,
  onTextChange,
  onEnter,
}: {
  readonly text: string;
  readonly onTextChange: (text: string) => void;
  readonly onEnter: (text: string) => void;
}) {
  const { m } = useCallsMessages();
  const [typed, setTyped] = useState(text);
  const [told, setTold] = useState(text);
  // Cleared, or set by the address, from outside.
  if (told !== text) {
    setTold(text);
    setTyped(text);
  }
  const report = useRef(onTextChange);
  report.current = onTextChange;
  useEffect(() => {
    const next = typed.trim();
    if (next === text) return;
    const timer = setTimeout(() => {
      setTold(next);
      report.current(next);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [typed, text]);
  return (
    <SearchInput
      type="search"
      aria-label={m.findAll}
      title={m.findAll}
      placeholder={m.find}
      value={typed}
      onChange={(event) => setTyped(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
          onEnter(typed.trim());
        }
      }}
      wrapperClassName="max-w-none flex-1 basis-40 max-md:basis-full"
    />
  );
}
