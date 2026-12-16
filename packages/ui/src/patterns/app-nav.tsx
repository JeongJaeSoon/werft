import { PanelLeft } from "lucide-react";
import {
  type ComponentProps,
  cloneElement,
  createContext,
  isValidElement,
  type JSX,
  type ReactNode,
  useContext,
  useId,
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
 * Folded, it is the same layout cut narrower: every icon stays where it is,
 * words fade without wrapping, and the rows that only make sense with words
 * close up. Nothing is taken out of the tree for it, so width, fade and the
 * rows' shift share one duration, and a folded row keeps its name for a
 * screen reader.
 */

// Class names are written out in full below: Tailwind finds them as literal
// text, so a name put together from parts would have no rule.
const MOVE = "duration-[var(--werft-motion-normal)]";
const FADE =
  "transition-opacity duration-[var(--werft-motion-normal)] group-data-[collapsed=true]/app-nav:opacity-0";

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
          "group/app-nav flex h-full w-[var(--werft-layout-sidebar-width)] min-w-0 flex-none flex-col overflow-hidden border-r bg-sidebar p-2 text-control text-foreground leading-5 transition-[width] data-[collapsed=true]:w-[var(--werft-layout-sidebar-rail-width)]",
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
  /** The fold button's name while the sidebar is open, e.g. "사이드바 접기". */
  readonly collapseLabel: string;
  /** Its name while folded, e.g. "사이드바 펼치기". */
  readonly expandLabel: string;
};

export function AppNavHead({
  mark,
  name,
  collapseLabel,
  expandLabel,
  className,
  ...props
}: AppNavHeadProps): JSX.Element {
  const { collapsed, onCollapsedChange } = useContext(AppNavContext);
  const label = collapsed ? expandLabel : collapseLabel;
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
      <div className="flex h-9 min-w-6 flex-[1_1_1.5rem] items-center gap-2 overflow-hidden font-medium">
        <span
          aria-hidden="true"
          className="grid size-6 flex-none place-items-center rounded-[var(--werft-radius-sm)] bg-primary text-caption text-primary-foreground"
        >
          {mark}
        </span>
        <span className={cn("truncate", FADE)}>{name}</span>
      </div>
      {onCollapsedChange ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-expanded={!collapsed}
          aria-label={label}
          title={label}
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
        "group-data-[collapsed=true]/app-nav:h-[calc(2*var(--werft-control-height-sm)+3*var(--werft-space-0-5))] group-data-[collapsed=true]/app-nav:flex-col group-data-[collapsed=true]/app-nav:items-stretch",
        className,
      )}
      {...props}
    />
  );
}

export type AppNavSwitchItemProps = SegmentedControlItemProps & {
  /** Shown in place of the words while folded. */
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
        "min-w-0 flex-1 justify-center [&>svg]:hidden",
        "group-data-[collapsed=true]/app-nav:flex-none group-data-[collapsed=true]/app-nav:px-0 group-data-[collapsed=true]/app-nav:[&>svg]:block",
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
// a negative margin that takes back the list's gap. `visibility` moves with
// the rest, so the row stays seen while it fades and takes no focus after.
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
  ),
} as const;

export type AppNavOnly = keyof typeof ONLY;

const ITEM = cn(
  "relative flex h-8 w-full flex-none items-center gap-2 overflow-hidden whitespace-nowrap rounded-control border-0 bg-transparent px-2 text-left font-normal text-control text-foreground no-underline",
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
} as const;

export type AppNavItemVariant = keyof typeof VARIANT;

interface ItemChildProps {
  readonly children?: ReactNode;
  readonly className?: string | undefined;
  readonly title?: string | undefined;
}

export type AppNavItemProps = Omit<ComponentProps<"button">, "type"> & {
  /** A 16px icon, or an avatar, before the words. */
  readonly icon?: ReactNode;
  /** After the words: a key hint, a status dot. It fades with the words. */
  readonly end?: ReactNode;
  /**
   * Drawn at the row's end; folded, it moves onto the icon's corner. It is
   * part of the row's name and tooltip either way.
   */
  readonly count?: number | string | undefined;
  /** Screen-reader text for the count, e.g. "답변 대기 5건". */
  readonly countLabel?: ReactNode | undefined;
  readonly countTone?: ItemCountTone | undefined;
  /** The page shown. A router link sets its own `aria-current` over this. */
  readonly current?: boolean | undefined;
  readonly variant?: AppNavItemVariant | undefined;
  /** Shown in one state only: `open` or `collapsed`. */
  readonly only?: AppNavOnly | undefined;
  /**
   * Render the single child (a link) as the row; its children are the row's
   * words. Without it the row is a button.
   */
  readonly asChild?: boolean | undefined;
};

export function AppNavItem({
  icon,
  end,
  count,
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
  const words = child ? child.props.children : children;
  const shared = {
    ...props,
    "data-slot": "app-nav-item",
    // Words cut by the row's width, or faded while folded, stay readable.
    title:
      title ??
      child?.props.title ??
      (typeof words === "string"
        ? count === undefined
          ? words
          : `${words} · ${count}`
        : undefined),
    className: cn(
      ITEM,
      VARIANT[variant],
      only && ONLY[only],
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
        <span className={cn("inline-flex flex-none items-center", FADE)}>
          {end}
        </span>
      )}
      {count === undefined && countLabel === undefined ? null : (
        <span className="inline-flex flex-none items-center group-data-[collapsed=true]/app-nav:absolute group-data-[collapsed=true]/app-nav:top-0.5 group-data-[collapsed=true]/app-nav:right-0.5">
          <ItemCount
            count={count}
            countLabel={countLabel}
            tone={countTone}
            compact={collapsed}
          />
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
      className="flex-none rounded-[var(--werft-radius-key)] border px-1 text-2xs text-subtle-foreground leading-4"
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

export type AppNavGroupProps = Omit<ComponentProps<"div">, "children"> & {
  readonly label: ReactNode;
  /** At the heading's right end, e.g. a link to the whole list. */
  readonly action?: ReactNode;
  /** `open`: the heading closes up while folded, where its rows do too. */
  readonly only?: "open" | undefined;
  readonly children: ReactNode;
};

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
  className,
  children,
  ...props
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
          only && ONLY[only],
          className,
        )}
        {...props}
      >
        <span id={headingId} className="min-w-0 truncate">
          {label}
        </span>
        {action === undefined ? null : (
          <span className="flex-none">{action}</span>
        )}
      </div>
      {children}
    </div>
  );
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

/** The rows pinned under the list: the way back, the person. */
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
