import {
  type ComponentProps,
  createContext,
  type JSX,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";

import { cn } from "../foundations/cn.ts";
import { scrollSideways } from "../foundations/scroll-sideways.ts";
import { TOUCH_CLASS } from "../foundations/touch.ts";
import { ItemCount, type ItemCountTone } from "./item-count.tsx";

/*
 * One choice out of a few, such as a list filter or a sort order. The items
 * are toggle buttons in a named group, each a Tab stop of its own, not a
 * tablist: picking one filters what is already on screen instead of showing
 * another panel. The track is a borderless grey bar as tall as a control
 * (the search field beside it), with the picked item raised on it as a white
 * thumb. Items that do not fit on one line stack one to a line, because a
 * track broken into uneven lines stops reading as one choice. They do not
 * scroll, so no scroll box clips a focus outline. `scroll` keeps them on one
 * line instead, in a scroll box padded wider than the outline.
 */

// The default TabsList colours its track and thumb from the same tokens
// (segment-track, segment-thumb, shadow-segment-thumb); its radius and
// padding are its own.
export const segmentTrackClassName =
  // w-fit: as a flex item in a column, stretch would carry the track past
  // the last item to the column's edge. 2px padding around the items makes
  // the control height.
  "inline-flex w-fit max-w-full flex-wrap items-center gap-0.5 rounded-control bg-segment-track p-0.5 max-md:gap-1 data-stacked:flex-col data-stacked:flex-nowrap data-stacked:items-stretch";

/**
 * Stacks the track's items when its own line breaks them, and only then. A
 * hidden track has no lines to read; showing it resizes it, which asks again.
 */
function stackWhenBroken(track: HTMLElement): void {
  delete track.dataset.stacked;
  const items = Array.from(track.children) as HTMLElement[];
  const first = items[0];
  if (
    first &&
    first.offsetHeight > 0 &&
    items.some((item) => item.offsetTop >= first.offsetTop + first.offsetHeight)
  ) {
    track.dataset.stacked = "";
  }
}
// Item height and side padding per track size. The track is as tall as a button
// beside it: `sm` as one inside a row.
const segmentItemSizeClassNames = {
  default: "h-[calc(var(--werft-control-height)-4px)] px-3",
  sm: "h-[calc(var(--werft-control-height-sm)-4px)] px-2",
} as const;

export type SegmentedControlSize = keyof typeof segmentItemSizeClassNames;

type SegmentedControlContextValue = {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly size: SegmentedControlSize;
};

const SegmentedControlContext =
  createContext<SegmentedControlContextValue | null>(null);

export type SegmentedControlProps = Omit<
  ComponentProps<"div">,
  "aria-label" | "role" | "defaultValue" | "onChange" | "ref"
> & {
  /** Names the choice for screen readers, e.g. "세션 상태". */
  readonly "aria-label": string;
  /** The `value` of the pressed item. */
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  /** One line that scrolls sideways when it does not fit, instead of stacking. */
  readonly scroll?: boolean | undefined;
  /** `sm` is the compact bar of a dense toolbar; default is a full control. */
  readonly size?: SegmentedControlSize | undefined;
};

export function SegmentedControl({
  className,
  value,
  onValueChange,
  scroll = false,
  size = "default",
  ...props
}: SegmentedControlProps): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the pick changes
  useEffect(() => {
    const scroller = box.current;
    if (!scroller) return;
    const reveal = () => {
      const item = scroller.querySelector<HTMLElement>("[aria-pressed=true]");
      if (!item) return;
      const pad =
        Number.parseFloat(getComputedStyle(scroller).paddingLeft) || 0;
      scrollSideways(scroller, item, pad);
    };
    reveal();
    // Counts arriving after the first paint widen the items and can push
    // the picked one out of view again.
    if (typeof ResizeObserver === "undefined" || !scroller.firstElementChild)
      return;
    const watch = new ResizeObserver(reveal);
    watch.observe(scroller.firstElementChild);
    return () => watch.disconnect();
  }, [value]);
  const track = useRef<HTMLDivElement>(null);
  // Every render: a new label, count or pick changes how wide the items are.
  useLayoutEffect(() => {
    if (!scroll && track.current) stackWhenBroken(track.current);
  });
  useEffect(() => {
    const items = track.current;
    if (scroll || !items?.parentElement) return;
    if (typeof ResizeObserver === "undefined") return;
    let frame = 0;
    // On the next frame: stacking resizes what is being observed, which the
    // browser reports as an error when done inside the callback.
    const arrange = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => stackWhenBroken(items));
    };
    const watch = new ResizeObserver(arrange);
    // The parent for its room, the track for a font that arrives late, and
    // the window because a parent as narrow as a stacked track does not grow.
    watch.observe(items.parentElement);
    watch.observe(items);
    window.addEventListener("resize", arrange);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", arrange);
      cancelAnimationFrame(frame);
    };
  }, [scroll]);
  const group = (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would need a visible legend; the group is named with aria-label.
    <div
      ref={track}
      role="group"
      data-slot="segmented-control"
      className={cn(
        segmentTrackClassName,
        scroll && "w-max max-w-none flex-nowrap",
        className,
      )}
      {...props}
    />
  );
  return (
    <SegmentedControlContext.Provider value={{ value, onValueChange, size }}>
      {scroll ? (
        // 4px around the track holds an item's 2px outline at 2px offset;
        // the negative margin keeps the track where it would be.
        <div
          ref={box}
          data-slot="segmented-control-scroll"
          className="-m-1 min-w-0 max-w-[calc(100%+0.5rem)] overflow-x-auto overscroll-x-contain p-1"
        >
          {group}
        </div>
      ) : (
        group
      )}
    </SegmentedControlContext.Provider>
  );
}

export type SegmentedControlItemProps = Omit<
  ComponentProps<"button">,
  "type" | "value" | "aria-pressed"
> & {
  readonly value: string;
  /** Drawn after the label; a 0 is only said. */
  readonly count?: number | string | undefined;
  /**
   * Screen-reader text for the count, e.g. "3개 실행 중". Without it the
   * number itself is read after the label.
   */
  readonly countLabel?: ReactNode | undefined;
  /**
   * `attention` or `danger` draws a count above 0 as a toned badge, for a
   * state someone has to act on (an unanswered question, a failure).
   */
  readonly countTone?: ItemCountTone | undefined;
};

/**
 * The label of a button that turns medium once pressed: as wide as the wider
 * of its two weights, pressed or not, so a press moves none of its neighbours.
 * Either can be the wider one: where letters are set on whole pixels, the
 * lighter may round up.
 */
export function PressedLabel({
  children,
}: {
  readonly children: string;
}): JSX.Element {
  return (
    <span
      data-label={children}
      className="inline-grid justify-items-center before:invisible before:h-0 before:font-medium before:content-[attr(data-label)] after:invisible after:h-0 after:font-normal after:content-[attr(data-label)]"
    >
      {children}
    </span>
  );
}

export function SegmentedControlItem({
  className,
  value,
  count,
  countLabel,
  countTone,
  onClick,
  children,
  ...props
}: SegmentedControlItemProps): JSX.Element {
  const group = useContext(SegmentedControlContext);
  if (group === null) {
    throw new Error("SegmentedControlItem must be inside a SegmentedControl");
  }
  return (
    <button
      type="button"
      data-slot="segmented-control-item"
      aria-pressed={group.value === value}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) group.onValueChange(value);
      }}
      className={cn(
        "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--werft-radius-sm)] border-0 bg-transparent font-normal text-description text-muted-foreground transition-[color,background-color,box-shadow] hover:text-foreground motion-reduce:transition-none",
        segmentItemSizeClassNames[group.size],
        TOUCH_CLASS,
        // Side by side, an end one is pressed past the track's end instead of
        // over its neighbour.
        "max-lg:first:not-last:after:right-0 max-lg:first:not-last:after:left-auto max-lg:first:not-last:after:translate-x-0 max-lg:last:not-first:after:left-0 max-lg:last:not-first:after:translate-x-0",
        // Stacked one to a line, the lines stand a thumb apart.
        "in-data-stacked:justify-start in-data-stacked:max-lg:h-11",
        "aria-pressed:bg-segment-thumb aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-segment-thumb",
        // A quiet count on the thumb reads one step darker than off it.
        "aria-pressed:[&_[data-slot=item-count]:not([data-tone])]:text-muted-foreground",
        "focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2",
        "disabled:pointer-events-none disabled:opacity-50",
        "[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
        className,
      )}
      {...props}
    >
      {typeof children === "string" ? (
        <PressedLabel>{children}</PressedLabel>
      ) : (
        children
      )}
      <ItemCount count={count} countLabel={countLabel} tone={countTone} />
    </button>
  );
}
