import { ChevronDown } from "lucide-react";
import {
  type ComponentProps,
  isValidElement,
  type JSX,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { cn } from "../foundations/cn.ts";
import { useCurrentSection } from "../foundations/use-current-section.ts";
import { useMediaQuery } from "../foundations/use-media-query.ts";
import { Button } from "../primitives/button.tsx";
import { Sheet, SheetContent, SheetTrigger } from "../primitives/sheet.tsx";
import { FIT_WITH_TOC, TOC_SIDE } from "./settings-fit.ts";

/*
 * A list of the pages or sections inside one screen, on its right, so every
 * page's own words start on one edge: the sections of a long setting. Use it
 * when there are four or more siblings and people stay a while; two or three
 * are LinkTabs, panels switched in place are Tabs. From 1280px the list stands
 * beside the page, 200px wide. Below that it folds behind one line above the
 * page that names where you are, and the line opens the list as a bottom
 * sheet. It lays out a page, not a dialog.
 */

// Tailwind's xl. The markup never depends on the width (CSS lays it out); only
// a sheet left open past this width closes.
const WIDE_QUERY = "(min-width: 80rem)";
const WIDE = {
  nav: "xl:top-4 xl:z-auto xl:mx-0 xl:w-[var(--werft-layout-toc-width)] xl:flex-none xl:self-start xl:border-0 xl:bg-transparent xl:px-0",
  // The list scrolls, which cuts off a focus ring outside the rows (2px wide,
  // 2px off): 4px of padding on every side holds it. The app's own
  // `a:focus-visible` offset beats a utility, so the rows cannot draw it inside.
  list: "max-xl:hidden xl:-m-1 xl:max-h-[calc(100dvh-2rem)] xl:overflow-y-auto xl:p-1",
} as const;
// Under the phone's header line, which lies over the page.
const FOLDED_BAR_TOP = "top-0 max-md:top-(--werft-layout-mobile-header-height)";
// A jump lands a section below the 45px bar (plus 15), whatever scroll margin
// the section sets itself on a wide screen.
const FOLDED_BAR_CLEARANCE = "max-xl:[&_[id][tabindex='-1']]:scroll-mt-15";
// PageFrame's padding, so the folded line runs to the frame's edges.
const FOLDED_BAR_BLEED =
  "-mx-4 px-4 md:-mx-[var(--werft-gutter)] md:px-[var(--werft-gutter)]";

export type SideNavLayoutProps = Omit<ComponentProps<"div">, "children"> & {
  /** A `SideNav`. */
  readonly nav: ReactNode;
  readonly children: ReactNode;
};

export function SideNavLayout({
  nav,
  children,
  className,
  ...props
}: SideNavLayoutProps): JSX.Element {
  return (
    <div
      data-slot="side-nav-layout"
      className={cn(
        "flex w-full flex-col gap-4",
        TOC_SIDE,
        "xl:gap-8",
        // In a settings page the list stands beside the column, not in it.
        nav && FIT_WITH_TOC,
        className,
      )}
      {...props}
    >
      {nav}
      {/* Runs to the page frame's edge like every other page. */}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export type SideNavProps = Omit<
  ComponentProps<"nav">,
  "aria-label" | "children"
> & {
  /** Names the list, e.g. "설정"; the folded button starts with it. */
  readonly "aria-label": string;
  /** The folded list's sheet has a close button: its name, in the screen's language. */
  readonly closeLabel: string;
  /** The current item's label, shown on the folded button after the name. */
  readonly current?: ReactNode | undefined;
  /**
   * Called when a link picked from the folded list's sheet closes it, after
   * the link's onClick. Move focus to what the link opened here; otherwise it
   * stays on the button.
   */
  readonly onPick?: (() => void) | undefined;
  readonly children: ReactNode;
};

export function SideNav({
  "aria-label": label,
  closeLabel,
  current,
  onPick,
  className,
  children,
  ...props
}: SideNavProps): JSX.Element {
  const wide = useMediaQuery(WIDE_QUERY, false);
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const landed = useRef(false);
  // Widening past the fold leaves no sheet to keep open.
  useEffect(() => {
    if (wide) setOpen(false);
  }, [wide]);
  // Bubbles up after the link's own onClick, which may scroll to a section
  // (the closed link no longer hears a click). A link that stops the click
  // keeps the sheet open and gets no onPick.
  const picked = (event: MouseEvent<HTMLDivElement>) => {
    if (!open || !(event.target as Element).closest("a")) return;
    landed.current = true;
    flushSync(() => setOpen(false));
    // Where the link scrolled stays: the button may be above the screen then.
    toggle.current?.focus({ preventScroll: true });
    onPick?.();
  };
  const list = (className?: string) => (
    // biome-ignore lint/a11y/noStaticElementInteractions: the handler only watches clicks from the links inside
    // biome-ignore lint/a11y/useKeyWithClickEvents: a link's Enter key reaches it as a click
    <div
      data-slot="side-nav-list"
      className={cn("flex flex-col gap-0.5", className)}
      onClick={picked}
    >
      {children}
    </div>
  );
  return (
    <nav
      data-slot="side-nav"
      aria-label={label}
      className={cn(
        "sticky z-10 border-b bg-background",
        FOLDED_BAR_TOP,
        FOLDED_BAR_BLEED,
        WIDE.nav,
        className,
      )}
      {...props}
    >
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <button
            ref={toggle}
            type="button"
            className="flex h-11 w-full items-center gap-2 text-left text-control focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus-ring xl:hidden"
          >
            <span className="flex-none text-caption leading-5 text-subtle-foreground">
              {label}
            </span>{" "}
            <span className="min-w-0 flex-1 truncate font-medium leading-5">
              {current}
            </span>
            <ChevronDown aria-hidden="true" className="size-4 shrink-0" />
          </button>
        </SheetTrigger>
        {/* One copy of the links at a time: while the sheet is up it holds them. */}
        {open ? null : list(WIDE.list)}
        <SheetContent
          title={label}
          closeLabel={closeLabel}
          className="[&_[data-slot=side-nav-link]]:min-h-11"
          // Handlers above the sheet in the page do not see its Escape.
          onKeyDown={(event) => {
            if (event.key === "Escape") event.stopPropagation();
          }}
          // A picked link has put focus where it wants it.
          onCloseAutoFocus={(event) => {
            if (!landed.current) return;
            landed.current = false;
            event.preventDefault();
          }}
        >
          {list()}
        </SheetContent>
      </Sheet>
    </nav>
  );
}

export type SideNavGroupProps = Omit<ComponentProps<"div">, "children"> & {
  /** The group's heading; leave it out when the list has one group. */
  readonly label?: ReactNode | undefined;
  readonly children: ReactNode;
};

export function SideNavGroup({
  label,
  className,
  children,
  ...props
}: SideNavGroupProps): JSX.Element {
  const headingId = useId();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset groups form controls, these are links
    <div
      role="group"
      aria-labelledby={label ? headingId : undefined}
      className={cn("flex flex-col gap-0.5", className)}
      {...props}
    >
      {label ? (
        <p
          id={headingId}
          className="m-0 px-2.5 pt-3 pb-1 text-caption leading-4 text-subtle-foreground"
        >
          {label}
        </p>
      ) : null}
      {children}
    </div>
  );
}

export type SideNavLinkProps = ComponentProps<"a"> & {
  /**
   * Where you are: `true` or "page" for the page shown, "location" for the
   * section scrolled to on one page. The caller decides. A router link sets
   * its own `aria-current="page"` once active, over this value: give it exact
   * matching, and make "location" items plain `#section` anchors.
   */
  readonly current?: boolean | "page" | "location" | undefined;
  /** Render the single child (a router link) as the item. */
  readonly asChild?: boolean | undefined;
};

export function SideNavLink({
  current = false,
  asChild = false,
  className,
  children,
  ...props
}: SideNavLinkProps): JSX.Element {
  return (
    <Button
      asChild
      variant="ghost"
      className={cn(
        // A name longer than the list is wide goes on to a second line.
        "h-auto min-h-[var(--werft-control-height)] w-full justify-start whitespace-normal border-0 px-2.5 py-1.5 text-left font-normal leading-5",
        current &&
          "bg-sidebar-selected font-medium text-sidebar-selected-text hover:bg-sidebar-selected hover:text-sidebar-selected-text",
        className,
      )}
      data-slot="side-nav-link"
      aria-current={current === true ? "page" : current || undefined}
      // Button's Slot merges these into the link: both onClicks run, both
      // classNames stay.
      {...(props as ComponentProps<typeof Button>)}
    >
      {asChild && isValidElement(children) ? (
        children
      ) : (
        <a href={props.href}>{children}</a>
      )}
    </Button>
  );
}

export type SideNavSectionGroup = {
  /** Left out for a group with no heading. */
  readonly label?: string | undefined;
  readonly items: readonly {
    /** The id of the element the page gives this section. */
    readonly id: string;
    readonly label: string;
    /** How many the section lists, after its label. */
    readonly count?: number | undefined;
  }[];
};

export type SideNavSectionsProps = {
  readonly "aria-label": string;
  /** See `SideNav`. */
  readonly closeLabel: string;
  readonly groups: readonly SideNavSectionGroup[];
  /** The sections, each an element with the item's `id` and `tabIndex={-1}`. */
  readonly children: ReactNode;
};

/**
 * The sections of one long page beside it: a link scrolls to its section and
 * focuses it, and the section being read stays marked as you scroll. Fewer than
 * four sections are seen without a list, so they have none.
 */
export function SideNavSections({
  "aria-label": label,
  closeLabel,
  groups,
  children,
}: SideNavSectionsProps): JSX.Element {
  const items = groups.flatMap((group) => group.items);
  const [current, pick] = useCurrentSection(items.map((item) => item.id));
  const jumped = useRef("");
  const land = (behavior: ScrollBehavior) => {
    const target = document.getElementById(jumped.current);
    target?.scrollIntoView({ block: "start", behavior });
    target?.focus({ preventScroll: true });
  };
  const link = (item: SideNavSectionGroup["items"][number]) => (
    <SideNavLink
      key={item.id}
      href={`#${item.id}`}
      current={current === item.id ? "location" : undefined}
      // By its words alone: the filled row is the sidebar's, for the page.
      className={current === item.id ? "xl:bg-transparent" : undefined}
      onClick={(event) => {
        // Stay off the URL hash: the router owns the location.
        event.preventDefault();
        jumped.current = item.id;
        land(
          matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "auto"
            : "smooth",
        );
        pick(item.id);
      }}
    >
      {item.label}
      {item.count === undefined ? null : (
        <span className="font-normal text-caption text-muted-foreground tabular-nums">
          {item.count}
        </span>
      )}
    </SideNavLink>
  );
  const listed = items.length >= 4;
  return (
    // One tree with and without the list: sections that come with a read must
    // not start the page's own parts again.
    <SideNavLayout
      className={listed ? FOLDED_BAR_CLEARANCE : undefined}
      nav={
        listed && (
          <SideNav
            aria-label={label}
            closeLabel={closeLabel}
            current={items.find((item) => item.id === current)?.label}
            // Closing the sheet sends focus to its button; take it back to the
            // section the link jumped to. On a phone the closed sheet then
            // leaves its step of the history, and the browser puts the page
            // back where it stood when the sheet opened: land once more.
            onPick={() => {
              land("auto");
              window.addEventListener(
                "popstate",
                () => requestAnimationFrame(() => land("auto")),
                { once: true, signal: AbortSignal.timeout(1000) },
              );
            }}
          >
            {groups
              .filter((group) => group.items.length > 0)
              .map((group, index) => (
                <SideNavGroup
                  key={group.label ?? `group-${index}`}
                  label={group.label}
                >
                  {group.items.map(link)}
                </SideNavGroup>
              ))}
          </SideNav>
        )
      }
    >
      {children}
    </SideNavLayout>
  );
}
