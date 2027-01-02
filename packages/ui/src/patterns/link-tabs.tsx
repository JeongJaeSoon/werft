import {
  type ComponentProps,
  cloneElement,
  isValidElement,
  type JSX,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
} from "react";

import { cn } from "../foundations/cn.ts";
import { PageTabs } from "../foundations/phone-places.tsx";
import { scrollSideways } from "../foundations/scroll-sideways.ts";
import { ItemCount, type ItemCountTone } from "../primitives/item-count.tsx";
import { Link } from "../primitives/link.tsx";
import { segmentTrackClassName } from "../primitives/segmented-control.tsx";
import { underlineTabClassName } from "../primitives/tabs.tsx";

/*
 * Route tabs: each tab is an address, so they are links in a `nav`, the one the
 * screen is on marked `aria-current="page"`. Panels switched inside one screen
 * are Tabs (role=tab) instead. The look is Tabs' line variant.
 */

export type LinkTabsProps = Omit<ComponentProps<"nav">, "aria-label"> & {
  /** Names the tabs for screen readers, e.g. "API 키 종류". */
  readonly "aria-label": string;
  /** `segment` is a choice under a row of tabs: a SegmentedControl's look. */
  readonly variant?: "line" | "segment" | undefined;
};

/**
 * Too many tabs scroll sideways inside the nav instead of wrapping. 4px of
 * room on every side keeps a focused tab's 2px outline at 2px offset out of
 * the scroll clip: padding given back by margin above, below and on the left,
 * and the list's own padding on the right, so the nav never grows past its
 * parent's right edge. On a phone the line runs to both edges of the page,
 * past its 16px. Under the line comes one space on every page, whatever gap its
 * column has (`--werft-stack-gap`). The tab one is on is brought into view, again once the words,
 * the counts or a font that came late change the tabs' widths.
 */
export function LinkTabs(props: LinkTabsProps): JSX.Element {
  // The row is drawn anew once a phone's place for it is there, and has to
  // bring its tab into view again.
  return (
    <PageTabs own={props.variant === "segment"}>
      <LinkTabRow {...props} />
    </PageTabs>
  );
}

function LinkTabRow({
  className,
  children,
  variant = "line",
  ...props
}: LinkTabsProps): JSX.Element {
  const nav = useRef<HTMLElement>(null);
  const shown = useRef("");
  const bring = useCallback(() => {
    const box = nav.current;
    const current = box?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!box || !current) return;
    const now = `${current.textContent} of ${box.textContent} ${box.scrollWidth}`;
    if (shown.current === now) return;
    shown.current = now;
    scrollSideways(box, current, 16);
  }, []);
  useEffect(bring);
  useEffect(() => {
    const row = nav.current?.firstElementChild;
    if (!row || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(bring);
    watch.observe(row);
    return () => watch.disconnect();
  }, [bring]);
  return (
    <nav
      ref={nav}
      data-slot="link-tabs"
      data-orientation="horizontal"
      className={cn(
        "group/tabs -my-1 -ml-1 overflow-x-auto py-1 pl-1 [scrollbar-width:none]",
        variant === "line" &&
          "mb-[calc(var(--werft-space-tab-gap)-var(--werft-stack-gap,1rem)-0.25rem)] max-md:-mx-4 max-md:scroll-px-4 max-md:pl-0",
        className,
      )}
      {...props}
    >
      <ul
        data-variant={variant}
        className={cn(
          "group/tabs-list m-0 list-none",
          variant === "segment"
            ? segmentTrackClassName
            : "flex w-max min-w-full gap-(--werft-space-tab-gap) border-border border-b py-0 pr-1 pl-0 max-md:px-4",
        )}
      >
        {children}
      </ul>
    </nav>
  );
}

// A router link's children may be a function of its state.
type ChildProps = { readonly children?: unknown };

export type LinkTabProps = ComponentProps<"a"> & {
  /**
   * The tab of the screen being shown; the caller matches the route. A router
   * link sets its own `aria-current` when it counts as active (TanStack does
   * for a parent path too), so give such a link exact matching.
   */
  readonly current?: boolean | undefined;
  /** Drawn after the label; a 0 is only said. */
  readonly count?: number | undefined;
  /**
   * Screen-reader text for the count, e.g. "3개 실행 중". Without it the
   * number itself is read after the label.
   */
  readonly countLabel?: ReactNode | undefined;
  /** Draws a count above 0 as a toned badge: somebody has to answer it. */
  readonly countTone?: ItemCountTone | undefined;
  /** Render the single child (a router link) as the tab. */
  readonly asChild?: boolean | undefined;
};

function append(children: unknown, extra: ReactNode): unknown {
  if (typeof children !== "function") {
    return (
      <>
        {children as ReactNode}
        {extra}
      </>
    );
  }
  return (...args: unknown[]) => (
    <>
      {children(...args)}
      {extra}
    </>
  );
}

export function LinkTab({
  className,
  current = false,
  count,
  countLabel,
  countTone,
  asChild = false,
  children,
  ...props
}: LinkTabProps): JSX.Element {
  const countNode =
    count === undefined ? null : (
      <ItemCount count={count} countLabel={countLabel} tone={countTone} />
    );
  const child =
    asChild && isValidElement<ChildProps>(children) ? children : null;
  return (
    <li className="flex">
      {/* Link brings asChild and the focus outline; its colour, weight and
          underline give way to the tab's. On a phone a short word is pressed
          past its ends, into the gaps beside it. */}
      <Link
        data-slot="link-tab"
        aria-current={current ? "page" : undefined}
        asChild={child !== null}
        className={cn(
          "relative flex items-center gap-2 whitespace-nowrap font-normal text-control text-muted-foreground no-underline!",
          "hover:text-foreground aria-[current=page]:font-medium group-data-[variant=line]/tabs-list:aria-[current=page]:text-sidebar-selected-text group-data-[variant=line]/tabs-list:aria-[current=page]:after:opacity-100",
          underlineTabClassName,
          "group-data-[variant=segment]/tabs-list:h-[calc(var(--werft-control-height)-4px)] group-data-[variant=segment]/tabs-list:gap-2 group-data-[variant=segment]/tabs-list:rounded-[var(--werft-radius-sm)] group-data-[variant=segment]/tabs-list:px-3 group-data-[variant=segment]/tabs-list:text-description",
          "group-data-[variant=segment]/tabs-list:aria-[current=page]:bg-segment-thumb group-data-[variant=segment]/tabs-list:aria-[current=page]:text-foreground group-data-[variant=segment]/tabs-list:aria-[current=page]:shadow-segment-thumb",
          className,
        )}
        {...props}
      >
        {child ? (
          countNode ? (
            cloneElement(child, {
              children: append(child.props.children, countNode),
            })
          ) : (
            child
          )
        ) : (
          <>
            {children}
            {countNode}
          </>
        )}
      </Link>
    </li>
  );
}
