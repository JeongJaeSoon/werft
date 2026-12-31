import { Ellipsis, PanelLeft } from "lucide-react";
import {
  Children,
  type ComponentProps,
  cloneElement,
  createContext,
  isValidElement,
  type JSX,
  type ReactElement,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { cn } from "../foundations/cn.ts";
import { Button } from "../primitives/button.tsx";
import { ItemCount, type ItemCountTone } from "../primitives/item-count.tsx";
import {
  SegmentedControl,
  SegmentedControlItem,
  type SegmentedControlItemProps,
  type SegmentedControlProps,
} from "../primitives/segmented-control.tsx";

/*
 * The app's sidebar: the workspace's head, a switch between its two sides, a
 * search row, the list of rows and a foot. It takes places and values only;
 * which rows there are, where they lead and whether it is folded are the
 * caller's.
 *
 * Folded, it is the same layout cut narrower: every icon steps onto the
 * rail's centre line, words fade without wrapping, and the rows that only
 * make sense with words close up. Nothing is taken out of the tree for it, so width, fade and the
 * rows' shift share one duration, and a folded row keeps its name for a
 * screen reader.
 */

// Class names are written out in full below: Tailwind finds them as literal
// text, so a name put together from parts would have no rule.
const MOVE = "duration-[var(--werft-motion-normal)]";
const FADE =
  "transition-opacity duration-[var(--werft-motion-normal)] group-data-[collapsed=true]/app-nav:opacity-0";
// Folded, the rail's 1px border takes one of its 48, so the right padding is
// one less than the left: the column the rows stand in is centred on x24, and
// the 16px icons, which start 8 into the row, are on it. The 24px avatar
// starts at the same place, so it steps 4 left to be on it too.
const RAIL_PADDING_END =
  "data-[collapsed=true]:pr-[calc(var(--werft-space-2)_-_1px)]";
const CENTRE_AVATAR =
  "[&>[data-slot=avatar]]:transition-[margin] [&>[data-slot=avatar]]:duration-[var(--werft-motion-normal)] group-data-[collapsed=true]/app-nav:[&>[data-slot=avatar]]:-ml-1";

/*
 * The two widths the sidebar changes at, as media queries for
 * `useMediaQuery`. They are Tailwind's `md` and `xl`, so what the caller
 * decides in script flips at the same width as its `md:` and `xl:` classes.
 */

/** From here the sidebar stands beside the page; narrower, the caller draws it another way (a menu). */
export const APP_NAV_BESIDE = "(min-width: 48rem)";
/** From here the open sidebar fits; narrower, the caller folds it and leaves `onCollapsedChange` out. */
export const APP_NAV_ROOMY = "(min-width: 80rem)";

interface AppNavContextValue {
  readonly collapsed: boolean;
  readonly onCollapsedChange: ((collapsed: boolean) => void) | undefined;
}

const AppNavContext = createContext<AppNavContextValue>({
  collapsed: false,
  onCollapsedChange: undefined,
});

export type AppNavProps = ComponentProps<"div"> & {
  /** Folded to its icons. */
  readonly collapsed?: boolean | undefined;
  /**
   * Called by the head's fold button with the state asked for. Left out, the
   * button is not drawn: a width too narrow for the open sidebar folds it
   * without a way back.
   */
  readonly onCollapsedChange?: ((collapsed: boolean) => void) | undefined;
};

export function AppNav({
  collapsed = false,
  onCollapsedChange,
  className,
  ...props
}: AppNavProps): JSX.Element {
  return (
    <AppNavContext.Provider value={{ collapsed, onCollapsedChange }}>
      <div
        data-slot="app-sidebar"
        data-collapsed={collapsed ? "true" : "false"}
        className={cn(
          "group/app-nav flex h-full w-[var(--werft-layout-sidebar-width)] min-w-0 flex-none flex-col overflow-hidden bg-sidebar p-2 text-control text-foreground leading-5 transition-[width] data-[collapsed=true]:w-[var(--werft-layout-sidebar-rail-width)]",
          RAIL_PADDING_END,
          MOVE,
          className,
        )}
        {...props}
      />
    </AppNavContext.Provider>
  );
}

export type AppNavHeadProps = Omit<ComponentProps<"div">, "children"> & {
  /** One or two letters on the workspace's tile. */
  readonly mark: string;
  /** The workspace's name, beside the tile. */
  readonly name: ReactNode;
  /**
   * An empty link to the first screen, e.g. a router link. The tile and the
   * name go inside it. Left out, they are plain text.
   */
  readonly home?:
    | ReactElement<{
        className?: string;
        title?: string | undefined;
        children?: ReactNode;
      }>
    | undefined;
  /** The fold button's name while the sidebar is open, e.g. "사이드바 접기". */
  readonly collapseLabel: string;
  /** Its name while folded, e.g. "사이드바 펼치기". */
  readonly expandLabel: string;
};

export function AppNavHead({
  mark,
  name,
  home,
  collapseLabel,
  expandLabel,
  className,
  ...props
}: AppNavHeadProps): JSX.Element {
  const { collapsed, onCollapsedChange } = useContext(AppNavContext);
  const label = collapsed ? expandLabel : collapseLabel;
  const brand = {
    title: typeof name === "string" ? name : undefined,
    className:
      "flex h-9 min-w-6 flex-[1_1_1.5rem] items-center gap-2 overflow-hidden font-medium text-inherit no-underline",
    children: (
      <>
        <span
          aria-hidden="true"
          className="grid size-6 flex-none place-items-center rounded-[var(--werft-radius-sm)] bg-primary text-caption text-primary-foreground"
        >
          {mark}
        </span>
        <span className={cn("truncate", FADE)}>{name}</span>
      </>
    ),
  };
  return (
    <div
      data-slot="app-nav-head"
      // The tile's row is 36 high folded or open, so the tile never moves;
      // the fold button wraps under it once there is no room beside it.
      className={cn(
        "mb-2 flex min-h-9 flex-none flex-wrap items-center justify-between gap-y-1 px-1",
        className,
      )}
      {...props}
    >
      {home ? cloneElement(home, brand) : <div {...brand} />}
      {onCollapsedChange ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-expanded={!collapsed}
          aria-label={label}
          title={label}
          // Folded, it wraps under the tile; its 28px box starts 2 before the
          // tile's so that its 16px icon is on the centre line too.
          className="group-data-[collapsed=true]/app-nav:-ml-0.5"
          onClick={() => onCollapsedChange(!collapsed)}
        >
          <PanelLeft aria-hidden="true" strokeWidth={1.5} />
        </Button>
      ) : null}
    </div>
  );
}

/** The switch between the sidebar's two sides; folded, two icons in a column. */
export function AppNavSwitch({
  className,
  ...props
}: SegmentedControlProps): JSX.Element {
  return (
    <SegmentedControl
      className={cn(
        "mb-2 flex h-[var(--werft-control-height)] w-full flex-none flex-nowrap transition-[height]",
        MOVE,
        // Two items and the track's three 2px gaps.
        "group-data-[collapsed=true]/app-nav:h-[calc(2*var(--werft-control-height-sm)+3*var(--werft-space-0-5))] max-lg:group-data-[collapsed=true]/app-nav:h-auto group-data-[collapsed=true]/app-nav:flex-col group-data-[collapsed=true]/app-nav:items-stretch",
        className,
      )}
      {...props}
    />
  );
}

export type AppNavSwitchItemProps = SegmentedControlItemProps & {
  /** Shown in place of the words while folded: an `<svg>` itself. */
  readonly icon: ReactNode;
};

export function AppNavSwitchItem({
  icon,
  title,
  className,
  children,
  ...props
}: AppNavSwitchItemProps): JSX.Element {
  return (
    <SegmentedControlItem
      title={title ?? (typeof children === "string" ? children : undefined)}
      className={cn(
        // min-w-0: the two halves stay equal and inside the sidebar however
        // long a language's words are; the words cut instead.
        "min-w-0 flex-1 justify-center [&>svg]:hidden [&>svg]:stroke-[1.5]",
        "group-data-[collapsed=true]/app-nav:flex-none group-data-[collapsed=true]/app-nav:justify-center group-data-[collapsed=true]/app-nav:px-0 group-data-[collapsed=true]/app-nav:[&>svg]:block",
        className,
      )}
      {...props}
    >
      {icon}
      <span className="min-w-0 truncate group-data-[collapsed=true]/app-nav:sr-only">
        {children}
      </span>
    </SegmentedControlItem>
  );
}

// A row that exists in one state only closes up in the other: no height, and
// a negative margin that takes back the list's gap, so it is for rows of the
// list, not the foot. `visibility` moves with the rest, so the row stays
// seen while it fades and takes no focus after.
const ONLY = {
  open: cn(
    "overflow-hidden transition-[opacity,height,padding,margin,visibility]",
    MOVE,
    // `!`: a heading right under the title sets its own height and padding
    // with a selector just as strong.
    "group-data-[collapsed=true]/app-nav:invisible group-data-[collapsed=true]/app-nav:-mt-0.5 group-data-[collapsed=true]/app-nav:mb-0 group-data-[collapsed=true]/app-nav:h-0! group-data-[collapsed=true]/app-nav:py-0! group-data-[collapsed=true]/app-nav:opacity-0",
  ),
  collapsed: cn(
    "transition-[opacity,height,margin,visibility]",
    MOVE,
    "group-data-[collapsed=false]/app-nav:invisible group-data-[collapsed=false]/app-nav:-mt-0.5 group-data-[collapsed=false]/app-nav:h-0 group-data-[collapsed=false]/app-nav:opacity-0",
    // Its count may reach past the row into the rail's free side.
    "group-data-[collapsed=true]/app-nav:overflow-visible",
  ),
} as const;

export type AppNavOnly = keyof typeof ONLY;

const ITEM = cn(
  "relative flex h-8 max-lg:h-11 w-full flex-none items-center gap-2 overflow-hidden whitespace-nowrap rounded-control border-0 bg-transparent px-2 text-left font-normal text-control text-foreground no-underline",
  "hover:bg-sidebar-hover",
  // The current page: a tinted row in the medium weight, its icon in the
  // row's own colour. No bar, no glow.
  "aria-[current=page]:bg-sidebar-selected aria-[current=page]:font-medium aria-[current=page]:text-sidebar-selected-text",
  "focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2",
  "[&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:stroke-[1.5] [&>svg]:text-muted-foreground aria-[current=page]:[&>svg]:text-current",
);

const VARIANT = {
  row: "",
  // The one filled row: what starts something, set apart from the list by a
  // wider gap under it.
  filled:
    "mb-1 bg-primary font-medium text-primary-foreground hover:bg-primary-hover [&>svg]:text-current",
  // A sunk field, not a button: tinted, no border, quiet words.
  search:
    "bg-sidebar-accent text-muted-foreground hover:bg-sidebar-accent hover:shadow-[inset_0_0_0_1px_var(--werft-color-border-strong)]",
  back: "text-muted-foreground",
  // A list's "N more" row: quiet words, as the way back is, also when a
  // router link marks it current (one under the whole list's address).
  more: "text-muted-foreground tabular-nums aria-[current=page]:bg-transparent aria-[current=page]:font-normal aria-[current=page]:text-muted-foreground",
} as const;

export type AppNavItemVariant = keyof typeof VARIANT;

interface ItemChildProps {
  readonly children?: ReactNode;
  readonly className?: string | undefined;
  readonly title?: string | undefined;
}

export type AppNavItemProps = Omit<ComponentProps<"button">, "type"> & {
  /** A 16px icon (an `<svg>` itself), or an avatar, before the words. */
  readonly icon?: ReactNode;
  /** After the words: a key hint, a status dot. It fades with the words. */
  readonly end?: ReactNode;
  /**
   * Drawn at the row's end; folded, it moves onto the icon's corner. It is
   * part of the row's name and tooltip either way.
   */
  readonly count?: number | string | undefined;
  /**
   * The figure drawn while folded, when `count` is too long for the icon's
   * corner (about three figures fit), e.g. "1k+" for "1,000+". The name and
   * the tooltip keep `count`.
   */
  readonly countFolded?: number | string | undefined;
  /** Screen-reader text for the count, e.g. "답변 대기 5건". */
  readonly countLabel?: ReactNode | undefined;
  readonly countTone?: ItemCountTone | undefined;
  /** The page shown. A router link sets its own `aria-current` over this. */
  readonly current?: boolean | undefined;
  readonly variant?: AppNavItemVariant | undefined;
  /** A row of the list shown in one state only: `open` or `collapsed`. */
  readonly only?: AppNavOnly | undefined;
  /**
   * Render the single child (a link) as the row; its children are the row's
   * words. The link's own props win over the row's, so its handlers are
   * never lost: put `onClick` on the link, where one on the row as well is
   * ignored. Without it the row is a button.
   */
  readonly asChild?: boolean | undefined;
  /**
   * The tooltip. Left out, it is the row's words and count; pass it when the
   * words are not plain text.
   */
  readonly title?: string | undefined;
};

// Words given as text, also in parts ("세션 (3)" as three children).
function plainText(words: ReactNode): string | undefined {
  const parts = Children.toArray(words);
  return parts.length > 0 &&
    parts.every((part) => typeof part === "string" || typeof part === "number")
    ? parts.join("")
    : undefined;
}

export function AppNavItem({
  icon,
  end,
  count,
  countFolded,
  countLabel,
  countTone,
  current = false,
  variant = "row",
  only,
  asChild = false,
  title,
  className,
  children,
  ...props
}: AppNavItemProps): JSX.Element {
  const { collapsed } = useContext(AppNavContext);
  const child =
    asChild && isValidElement<ItemChildProps>(children) ? children : null;
  if (asChild && !child) {
    // Falling back to a button would draw a row that leads nowhere.
    throw new Error("AppNavItem asChild needs a single element child");
  }
  const words = child ? child.props.children : children;
  const text = plainText(words);
  const folded = countFolded ?? count;
  // Folded, a count sits on the icon's upper right. A row that stands in for
  // a whole list (shown folded only) starts its total where a one-figure
  // badge starts and grows into the rail's free side, so two figures cover
  // no more of the icon than one; a wider one stops 2px inside the rail.
  const corner =
    only !== "collapsed"
      ? "group-data-[collapsed=true]/app-nav:right-0.5"
      : String(folded ?? "").length > 2
        ? "group-data-[collapsed=true]/app-nav:pointer-events-none group-data-[collapsed=true]/app-nav:-right-1.5"
        : "group-data-[collapsed=true]/app-nav:pointer-events-none group-data-[collapsed=true]/app-nav:left-[calc(100%-1rem)]";
  const shared = {
    ...props,
    ...child?.props,
    "data-slot": "app-nav-item",
    // Words cut by the row's width, or faded while folded, stay readable.
    title:
      child?.props.title ??
      title ??
      (text === undefined || count === undefined ? text : `${text} · ${count}`),
    className: cn(
      ITEM,
      VARIANT[variant],
      only && ONLY[only],
      CENTRE_AVATAR,
      className,
      child?.props.className,
    ),
    ...(current ? { "aria-current": "page" as const } : {}),
  };
  const content = (
    <>
      {icon}
      <span className={cn("min-w-0 flex-1 truncate", FADE)}>{words}</span>
      {end === undefined ? null : (
        // Half the row at most, so a long one leaves the words their room.
        <span
          className={cn(
            "inline-flex max-w-1/2 shrink-0 items-center overflow-hidden",
            FADE,
          )}
        >
          {end}
        </span>
      )}
      {/* Only when ItemCount has something to draw or to say. */}
      {count === undefined &&
      (countTone === undefined ||
        countLabel === undefined ||
        countLabel === null) ? null : (
        <span
          className={cn(
            "inline-flex flex-none items-center group-data-[collapsed=true]/app-nav:absolute group-data-[collapsed=true]/app-nav:top-0.5",
            corner,
          )}
        >
          {collapsed ? (
            <ItemCount
              count={folded}
              // The figure drawn may be the short one; the name keeps the
              // whole count.
              countLabel={
                countLabel ?? (countFolded === undefined ? undefined : count)
              }
              tone={countTone}
              compact={true}
            />
          ) : (
            <ItemCount count={count} countLabel={countLabel} tone={countTone} />
          )}
        </span>
      )}
    </>
  );
  return child ? (
    cloneElement(child, shared, content)
  ) : (
    <button type="button" {...shared}>
      {content}
    </button>
  );
}

/** A key hint at a row's end, e.g. "⌘K". Say the keys on the row itself with `aria-keyshortcuts`. */
export function AppNavKey({
  children,
}: {
  readonly children: ReactNode;
}): JSX.Element {
  return (
    // Not a <kbd>: hidden from screen readers, it has nothing to mean.
    <span
      aria-hidden="true"
      data-slot="app-nav-key"
      className="flex-none rounded-[var(--werft-radius-key)] border px-1 text-caption text-subtle-foreground leading-4"
    >
      {children}
    </span>
  );
}

export type AppNavListProps = Omit<ComponentProps<"nav">, "aria-label"> & {
  /** Names the list, e.g. "주 메뉴". */
  readonly "aria-label": string;
};

/** The rows. Only this part scrolls, so the head and the foot stay in view. */
export function AppNavList({
  className,
  ...props
}: AppNavListProps): JSX.Element {
  return (
    <nav
      data-slot="app-nav-list"
      // The box that scrolls cuts what passes it: it reaches the sidebar's
      // edges, and pads itself, so a row's focus outline fits inside.
      className={cn(
        "-mx-2 -mb-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pt-2 pb-1",
        className,
      )}
      {...props}
    />
  );
}

export interface AppNavGroupProps {
  /**
   * In a menu of settings: four groups and all their rows fit a laptop's
   * window without scrolling.
   */
  readonly tight?: boolean | undefined;
  readonly label: ReactNode;
  /**
   * At the heading's right end, e.g. a short link to the whole list. Folded,
   * it is hidden with the heading's words.
   */
  readonly action?: ReactNode;
  /** `open`: the heading closes up while folded, where its rows do too. */
  readonly only?: "open" | undefined;
  /** For the heading. */
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

/**
 * Rows under a heading. The heading stands apart from the rows: more room
 * above it than between rows, the medium weight, a step darker than the
 * faintest words. It does not fold its rows away. Folded, it keeps its
 * height as the break between two lists and only its words go.
 */
export function AppNavGroup({
  label,
  action,
  only,
  tight = false,
  className,
  children,
}: AppNavGroupProps): JSX.Element {
  const headingId = useId();
  return (
    // `contents`: the heading and the rows sit in the list's own column, so
    // one gap runs through all of it.
    // biome-ignore lint/a11y/useSemanticElements: a fieldset groups form controls, these are links
    <div role="group" aria-labelledby={headingId} className="contents">
      <div
        data-slot="app-nav-group"
        className={cn(
          "flex h-11 flex-none items-center justify-between gap-2 whitespace-nowrap px-2 pt-6 pb-1 font-medium text-caption text-muted-foreground leading-4 transition-colors",
          MOVE,
          "group-data-[collapsed=true]/app-nav:text-transparent",
          // Right under the list's title there is no break to make.
          "[[data-slot=app-nav-title]+*>&]:h-9 [[data-slot=app-nav-title]+*>&]:pt-4",
          tight &&
            "h-5 pt-1 pb-0 group-data-[collapsed=true]/app-nav:h-1 group-data-[collapsed=true]/app-nav:p-0",
          only && ONLY[only],
          className,
        )}
      >
        <span id={headingId} className="min-w-0 truncate">
          {label}
        </span>
        {action === undefined ? null : (
          <span className="flex-none group-data-[collapsed=true]/app-nav:invisible">
            {action}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}

export interface AppNavMoreProps {
  /** How many rows the list has. */
  readonly total: number;
  /** How many of them are drawn above this row. */
  readonly shown: number;
  /**
   * The link to the whole list, given how many rows are not drawn, e.g.
   * `(more) => <a href="/sessions">{`${more}개 더 보기`}</a>`.
   */
  readonly children: (more: number) => ReactElement;
}

/**
 * A list's last row while it has more rows than it draws: how many more, and
 * the way to all of them. With every row drawn it is not there, so its
 * absence says that is all. Open only: folded, the list's own row carries the
 * whole count.
 */
export function AppNavMore({
  total,
  shown,
  children,
}: AppNavMoreProps): JSX.Element | null {
  if (total <= shown) return null;
  return (
    <AppNavItem
      variant="more"
      only="open"
      // In the 24px place an avatar takes, so the words start where the
      // names above start.
      icon={
        <span
          aria-hidden="true"
          className="grid size-6 flex-none place-items-center"
        >
          <Ellipsis className="size-4 stroke-[1.5]" />
        </span>
      }
      asChild={true}
    >
      {children(total - shown)}
    </AppNavItem>
  );
}

/**
 * How many rows each list under a heading draws: `most` while they fit, fewer
 * in a short window, so that the lists' last rows (each list's "N more") stay
 * in view rather than below the list's scroll. Put `ref` on the
 * `AppNavList`; `totals` are the lists' lengths. Every list draws the same
 * number, one at least.
 */
export function useAppNavRows(
  totals: readonly number[],
  most = 6,
): {
  readonly ref: (list: HTMLElement | null) => void;
  readonly shown: number;
} {
  // State, not a ref object, so a list drawn later or swapped for another is
  // the one measured and watched.
  const [list, setList] = useState<HTMLElement | null>(null);
  const sidebar = list?.closest<HTMLElement>(SIDEBAR) ?? null;
  // A new object asks for a render, so the effect below measures again.
  const [fit, setFit] = useState({ shown: most });
  const lists = `${most}:${totals.join(" ")}`;
  const [measured, setMeasured] = useState(lists);
  if (measured !== lists) {
    setMeasured(lists);
    setFit({ shown: most });
  }
  // The sidebar is as tall as the window, folded or open; the list is not
  // (the head is taller folded), so the sidebar's height is the room.
  const room = useRef<number | null>(null);
  // Start over at the most rows when the room has changed, then take a row from
  // every list while the list scrolls. Each step re-renders before the
  // browser paints, so no step in between is seen.
  useLayoutEffect(() => {
    // Folded, the rows are closed up and say nothing about the room.
    if (list === null || sidebar === null || folded(sidebar)) return;
    if (sidebar.clientHeight !== room.current) {
      room.current = sidebar.clientHeight;
      if (fit.shown !== most) {
        setFit({ shown: most });
        return;
      }
    }
    if (fit.shown > 1 && list.scrollHeight > list.clientHeight) {
      setFit({ shown: fit.shown - 1 });
    }
  });
  useEffect(() => {
    if (sidebar === null || typeof ResizeObserver === "undefined") return;
    // Its width changes every frame while it folds or opens; only a new
    // height is a new room.
    let height = sidebar.clientHeight;
    const watch = new ResizeObserver(() => {
      if (sidebar.clientHeight === height) return;
      height = sidebar.clientHeight;
      setFit((now) => ({ shown: now.shown }));
    });
    watch.observe(sidebar);
    return () => watch.disconnect();
  }, [sidebar]);
  // While the sidebar opens the rows are still growing, so the list is
  // measured again once it has opened.
  useEffect(() => {
    if (sidebar === null) return;
    const opened = (event: Event) => {
      if (
        event.target === sidebar &&
        (event as TransitionEvent).propertyName === "width"
      ) {
        setFit((now) => ({ shown: now.shown }));
      }
    };
    sidebar.addEventListener("transitionend", opened);
    return () => sidebar.removeEventListener("transitionend", opened);
  }, [sidebar]);
  return { ref: setList, shown: fit.shown };
}

const SIDEBAR = "[data-slot=app-sidebar]";

function folded(sidebar: HTMLElement): boolean {
  return sidebar.getAttribute("data-collapsed") === "true";
}

/** What the list is, when the rows are a page's own list (the settings). */
export function AppNavTitle({
  className,
  ...props
}: ComponentProps<"div">): JSX.Element {
  return (
    <div
      data-slot="app-nav-title"
      className={cn(
        "h-6.5 flex-none truncate px-2 pt-1 font-medium",
        ONLY.open,
        className,
      )}
      {...props}
    />
  );
}

/**
 * The rows pinned under the list: the way back, the person. Folded, the
 * person is the avatar alone; what waits for an answer is the inbox row's
 * count, not a bell here.
 */
export function AppNavFoot({
  className,
  ...props
}: ComponentProps<"div">): JSX.Element {
  return (
    <div
      data-slot="app-nav-foot"
      className={cn(
        "mt-2 flex flex-none flex-col gap-1 border-t pt-2",
        className,
      )}
      {...props}
    />
  );
}
