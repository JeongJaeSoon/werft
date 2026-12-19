import { ChevronDown } from "lucide-react";
import {
  type ComponentProps,
  isValidElement,
  type JSX,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { cn } from "../foundations/cn.ts";
import { useCurrentSection } from "../foundations/use-current-section.ts";
import { Button } from "../primitives/button.tsx";

/*
 * A list of the pages or sections inside one screen, on its left: settings
 * pages, or the sections of a long agent setting. Use it when there are four
 * or more siblings and people stay a while; two or three are LinkTabs, panels
 * switched in place are Tabs. Below lg the list folds behind one line above
 * the page that names where you are: from md the app's sidebar already takes
 * the left, and both beside the page leave it too narrow. It lays out a page,
 * not a dialog: a Radix dialog takes Escape before the folded list can.
 */

/*
 * Where this part still differs from the prototype, each in one place so the
 * piece that closes the gap changes one line: the prototype folds below 768
 * once the app sidebar rails itself (WIDE), opens the folded list as a bottom
 * sheet instead of unfolding it under the line, and sticks the line under a
 * 48px phone header (FOLDED_BAR_TOP).
 */
const WIDE = {
  layout: "lg:flex-row lg:gap-8",
  nav: "lg:top-4 lg:z-auto lg:mx-0 lg:w-[var(--werft-layout-toc-width)] lg:flex-none lg:self-start lg:border-0 lg:bg-transparent lg:px-0",
  list: "lg:mt-0 lg:flex lg:max-h-[calc(100dvh-2rem)]",
  hideFoldedBar: "lg:hidden",
} as const;
const FOLDED_BAR_TOP = "top-0";
// A jump lands a section below the 40px bar (plus 16), whatever scroll margin
// the section sets itself on a wide screen.
const FOLDED_BAR_CLEARANCE = "max-lg:[&_[id][tabindex='-1']]:scroll-mt-14";
// PageFrame's padding, so the folded line runs to the frame's edges.
const FOLDED_BAR_BLEED = "-mx-4 px-4 md:-mx-6 md:px-6";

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
      className={cn("flex w-full flex-col gap-4", WIDE.layout, className)}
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
  /** The current item's label, shown on the folded button after the name. */
  readonly current?: ReactNode | undefined;
  /**
   * Called when a link picked from the unfolded list folds it away, after the
   * link's onClick. Move focus to what the link opened here; otherwise it
   * stays on the button.
   */
  readonly onPick?: (() => void) | undefined;
  readonly children: ReactNode;
};

export function SideNav({
  "aria-label": label,
  current,
  onPick,
  className,
  children,
  ...props
}: SideNavProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const picking = useRef(false);
  const fold = () => {
    setOpen(false);
    toggle.current?.focus();
  };
  // Folds before the link's own onClick, which may scroll to a section below
  // the list and must measure the page without it.
  const pick = (event: MouseEvent<HTMLDivElement>) => {
    picking.current = open && !!(event.target as Element).closest("a");
    if (!picking.current) return;
    flushSync(() => setOpen(false));
    // Where the link scrolls stays: the button may be above the screen then.
    toggle.current?.focus({ preventScroll: true });
  };
  // Bubbles up after the link's own onClick; a link that stops the click
  // keeps focus on the button and gets no onPick.
  const picked = () => {
    if (!picking.current) return;
    picking.current = false;
    onPick?.();
  };
  const closeOnEscape = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open || event.key !== "Escape" || event.defaultPrevented) return;
    // Folding the list is all this Escape does; handlers above it in the page
    // do not see it.
    event.preventDefault();
    event.stopPropagation();
    fold();
  };
  return (
    <nav
      data-slot="side-nav"
      aria-label={label}
      className={cn(
        "sticky z-10 border-b bg-surface",
        FOLDED_BAR_TOP,
        FOLDED_BAR_BLEED,
        WIDE.nav,
        className,
      )}
      {...props}
    >
      <button
        ref={toggle}
        type="button"
        className={cn(
          "flex h-[calc(var(--spacing)*10-1px)] w-full items-center gap-2 text-left text-control focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus-ring",
          WIDE.hideFoldedBar,
        )}
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="flex-none text-caption leading-5 text-subtle-foreground">
          {label}
        </span>{" "}
        <span className="min-w-0 flex-1 truncate font-medium leading-5">
          {current}
        </span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0" />
      </button>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the handlers only watch clicks and keys from the links inside */}
      <div
        id={listId}
        className={cn(
          open ? "flex pb-2" : "hidden",
          "max-h-[calc(100dvh-2.5rem)] flex-col gap-0.5 overflow-y-auto",
          WIDE.list,
          "lg:pb-0",
        )}
        onClickCapture={pick}
        onClick={picked}
        onKeyDown={closeOnEscape}
      >
        {children}
      </div>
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
        "w-full justify-start border-0 px-2.5 font-normal",
        current && "bg-hover font-medium text-foreground",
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
  }[];
};

export type SideNavSectionsProps = {
  readonly "aria-label": string;
  readonly groups: readonly SideNavSectionGroup[];
  /** The sections, each an element with the item's `id` and `tabIndex={-1}`. */
  readonly children: ReactNode;
};

/**
 * The sections of one long page beside it: a link scrolls to its section and
 * focuses it, and the section being read stays marked as you scroll. The list
 * shows however short the page is, so every page of a kind keeps one layout.
 */
export function SideNavSections({
  "aria-label": label,
  groups,
  children,
}: SideNavSectionsProps): JSX.Element {
  const items = groups.flatMap((group) => group.items);
  const [current, pick] = useCurrentSection(items.map((item) => item.id));
  const jumped = useRef<string>(undefined);
  const link = (item: SideNavSectionGroup["items"][number]) => (
    <SideNavLink
      key={item.id}
      href={`#${item.id}`}
      current={current === item.id ? "location" : undefined}
      onClick={(event) => {
        // Stay off the URL hash: the router owns the location.
        event.preventDefault();
        const target = document.getElementById(item.id);
        target?.scrollIntoView({
          block: "start",
          behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "auto"
            : "smooth",
        });
        target?.focus({ preventScroll: true });
        jumped.current = item.id;
        pick(item.id);
      }}
    >
      {item.label}
    </SideNavLink>
  );
  return (
    <SideNavLayout
      className={FOLDED_BAR_CLEARANCE}
      nav={
        <SideNav
          aria-label={label}
          current={items.find((item) => item.id === current)?.label}
          // Folding the list sends focus to its button; take it back to the
          // section the link jumped to.
          onPick={() =>
            document
              .getElementById(jumped.current ?? "")
              ?.focus({ preventScroll: true })
          }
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
      }
    >
      {children}
    </SideNavLayout>
  );
}
