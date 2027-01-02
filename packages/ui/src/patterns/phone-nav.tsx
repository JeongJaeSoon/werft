import { ChevronRight } from "lucide-react";
import {
  type ComponentProps,
  cloneElement,
  isValidElement,
  type JSX,
  type ReactElement,
  type ReactNode,
} from "react";

import { cn } from "../foundations/cn.ts";
import { TOUCH_CLASS } from "../foundations/touch.ts";
import { ItemCount, type ItemCountTone } from "../primitives/item-count.tsx";

/*
 * A phone's frame, below md where there is no sidebar: one line on top (a way
 * back, the page's title, one action) and a line of tabs at the bottom. From
 * md both are gone and the sidebar stands beside the page. Which tabs there
 * are, where they lead and which is current are the caller's.
 */

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2";

export type PhoneHeaderProps = Omit<ComponentProps<"header">, "title"> & {
  /** A `PhoneHeaderButton` leading back up, before the title. */
  readonly back?: ReactNode;
  /** A face or a service's logo, 20px, before the title. */
  readonly icon?: ReactNode;
  /** The page's title. The page's own `h1` should then not repeat it on a phone. */
  readonly title?: ReactNode;
  /** Receives where a page puts a quiet line under its title. */
  readonly underRef?: ((element: HTMLElement | null) => void) | undefined;
  /** `PhoneHeaderButton`s at the line's end. */
  readonly actions?: ReactNode;
};

/** The phone's line on top, 48px, staying at the top while the page scrolls. */
export function PhoneHeader({
  back,
  icon,
  title,
  underRef,
  actions,
  className,
  ...props
}: PhoneHeaderProps): JSX.Element {
  return (
    <header
      data-slot="phone-header"
      className={cn(
        "sticky top-0 z-20 flex h-(--werft-layout-mobile-header-height) flex-none items-center gap-2 bg-background pr-2 pl-4 md:hidden",
        className,
      )}
      {...props}
    >
      {back ? (
        <span data-slot="phone-back" className="-mr-2 -ml-4 flex flex-none">
          {back}
        </span>
      ) : null}
      {icon ? (
        <span
          data-slot="page-icon"
          aria-hidden="true"
          className="grid size-5 flex-none place-items-center text-muted-foreground [&_svg]:size-5"
        >
          {icon}
        </span>
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          data-slot="phone-header-title"
          className="truncate font-semibold text-part tracking-[-0.015em] has-[+:not(:empty)]:leading-5"
        >
          {title}
        </span>
        {underRef ? (
          <span
            ref={underRef}
            className="flex min-w-0 items-center gap-2 truncate text-caption text-muted-foreground leading-4 empty:hidden [&_*]:text-caption [&_*]:leading-4"
          />
        ) : null}
      </span>
      {/* A menu's own ⋯ button stands here as the others do. */}
      {actions ? (
        <span className="flex flex-none items-center gap-2 [&_[data-size=icon-sm]>svg]:size-5 [&_[data-size=icon-sm]]:size-9">
          {actions}
        </span>
      ) : null}
    </header>
  );
}

export type PhoneHeaderButtonProps = ComponentProps<"button"> & {
  /** Render the single child (a link) as the button. */
  readonly asChild?: boolean | undefined;
};

/**
 * A 36px icon button of the header line with a 20px icon. It has no words, so
 * give it `aria-label`, and `title` for the pointer.
 */
export function PhoneHeaderButton({
  asChild = false,
  className,
  children,
  ...props
}: PhoneHeaderButtonProps): JSX.Element {
  const child = asChild ? asChildOf("PhoneHeaderButton", children) : null;
  const shared = {
    ...props,
    ...child?.props,
    "data-slot": "phone-header-button",
    className: cn(
      "inline-grid size-9 flex-none place-items-center rounded-control text-muted-foreground no-underline hover:bg-hover hover:text-foreground [&>svg]:size-5 [&>svg]:stroke-[1.5]",
      TOUCH_CLASS,
      FOCUS,
      className,
      child?.props.className,
    ),
  };
  return child ? (
    cloneElement(child, shared)
  ) : (
    <button type="button" {...shared}>
      {children}
    </button>
  );
}

/** The phone's tab line, 56px at the screen's foot; its tabs share the width. */
export function PhoneTabBar({
  className,
  ...props
}: ComponentProps<"nav">): JSX.Element {
  return (
    <nav
      data-slot="phone-tab-bar"
      className={cn(
        "fixed inset-x-0 bottom-0 z-20 grid h-(--werft-layout-mobile-tabbar-height) auto-cols-fr grid-flow-col border-t bg-background md:hidden",
        className,
      )}
      {...props}
    />
  );
}

export type PhoneTabProps = Omit<ComponentProps<"a">, "children"> & {
  /** A 20px icon (an `<svg>`) over the words. */
  readonly icon: ReactNode;
  /** The tab's words; the single child link's own children when `asChild`. */
  readonly children: ReactNode;
  /** Drawn on the icon's upper right; 0 draws nothing. */
  readonly count?: number | string | undefined;
  /** Screen-reader text for the count, heard after the words. */
  readonly countLabel?: ReactNode | undefined;
  readonly countTone?: ItemCountTone | undefined;
  /** The page shown. A router link sets its own `aria-current` over this. */
  readonly current?: boolean | undefined;
  /** Render the single child (a link) as the tab. */
  readonly asChild?: boolean | undefined;
};

/**
 * One tab: the icon over its words, the current one in the selected colour and
 * the medium weight. The words come first in the document so the tab's name
 * starts with what it shows, then the count; the icon is drawn above them.
 */
export function PhoneTab({
  icon,
  count,
  countLabel,
  countTone,
  current = false,
  asChild = false,
  className,
  children,
  ...props
}: PhoneTabProps): JSX.Element {
  const child = asChild ? asChildOf("PhoneTab", children) : null;
  const words = child ? child.props.children : children;
  const content = (
    <>
      <span className="order-2 max-w-full truncate">{words}</span>
      <span className="relative order-1 grid h-5.5 place-items-center [&>svg]:size-5 [&>svg]:stroke-[1.5]">
        {icon}
        {count === undefined || count === 0 ? null : (
          <span className="absolute -top-1 left-3.5 flex">
            <ItemCount
              count={count}
              countLabel={countLabel}
              tone={countTone}
              compact="tab"
            />
          </span>
        )}
      </span>
    </>
  );
  const shared = {
    ...(current ? { "aria-current": "page" as const } : {}),
    ...props,
    ...child?.props,
    "data-slot": "phone-tab",
    className: cn(
      "flex min-w-0 flex-col items-center justify-center gap-1 text-caption text-subtle-foreground [--werft-text-xs:0.75rem] leading-4 no-underline",
      "hover:no-underline aria-[current=page]:font-medium aria-[current=page]:text-sidebar-selected-text",
      FOCUS,
      className,
      child?.props.className,
    ),
  };
  return child ? (
    cloneElement(child, shared, content)
  ) : (
    <a {...shared}>{content}</a>
  );
}

export type PhoneMenuRowProps = Omit<ComponentProps<"div">, "title"> & {
  /** A `PhoneMenuTile`, or an avatar, before the words. */
  readonly lead?: ReactNode | undefined;
  readonly title: ReactNode;
  /** One quiet line under the title. */
  readonly description?: ReactNode | undefined;
  /** Before the chevron: a count, a tag. */
  readonly end?: ReactNode | undefined;
  /** A chevron at the end, for a row that opens another page. */
  readonly chevron?: boolean | undefined;
  /** Render the single child (a link or button) as the row; its children are ignored. */
  readonly asChild?: boolean | undefined;
};

/** The 32px tile of a `PhoneMenuRow`, a 16px icon on the quiet tile colour. */
export function PhoneMenuTile({
  icon,
}: {
  readonly icon: ReactNode;
}): JSX.Element {
  return (
    <span
      aria-hidden="true"
      data-slot="phone-menu-tile"
      className="grid size-8 flex-none place-items-center rounded-control bg-(--werft-color-tile) text-(--werft-color-tile-foreground) [&>svg]:size-4 [&>svg]:stroke-[1.5]"
    >
      {icon}
    </span>
  );
}

/**
 * The rows of a menu page such as the phone's "More": lines between them, no
 * frame. Once one row has a line under its title, all are as tall as it.
 */
export function PhoneMenu({
  className,
  ...props
}: ComponentProps<"ul">): JSX.Element {
  return (
    <ul
      data-slot="phone-menu"
      className={cn(
        "m-0 flex list-none flex-col p-0 has-[[data-slot=phone-menu-description]]:[&_[data-slot=phone-menu-row]]:min-h-(--werft-phone-row-two)",
        className,
      )}
      {...props}
    />
  );
}

/**
 * One row of a `PhoneMenu`, as tall as a table's row: the lead, the title
 * with an optional line under it, then `end` and a chevron. Put it in an `li`.
 */
export function PhoneMenuRow({
  lead,
  title,
  description,
  end,
  chevron = false,
  asChild = false,
  className,
  children,
  ...props
}: PhoneMenuRowProps): JSX.Element {
  const content = (
    <>
      {lead ? (
        <span className="grid size-8 flex-none place-items-center *:size-8">
          {lead}
        </span>
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium">{title}</span>
        {description ? (
          <span
            data-slot="phone-menu-description"
            className="mt-0.5 truncate text-description text-subtle-foreground"
          >
            {description}
          </span>
        ) : null}
      </span>
      {end ? (
        <span className="flex flex-none items-center gap-2">{end}</span>
      ) : null}
      {chevron ? (
        <ChevronRight
          aria-hidden="true"
          className="size-4 flex-none stroke-[1.5] text-subtle-foreground"
        />
      ) : null}
    </>
  );
  const child = asChild ? asChildOf("PhoneMenuRow", children) : null;
  const shared = {
    ...props,
    ...child?.props,
    "data-slot": "phone-menu-row",
    className: cn(
      "flex min-h-(--werft-phone-row-one) w-full min-w-0 items-center gap-3 border-0 border-b bg-transparent py-2 text-left font-normal text-control text-foreground no-underline",
      child && "hover:bg-hover hover:no-underline",
      FOCUS,
      className,
      child?.props.className,
    ),
  };
  return child ? (
    cloneElement(child, shared, content)
  ) : (
    <div {...shared}>{content}</div>
  );
}

interface ChildProps {
  readonly children?: ReactNode;
  readonly className?: string | undefined;
}

// The single child of an `asChild` part, its props over the part's and its
// class after the part's. Anything else would draw a part that leads nowhere.
function asChildOf(
  part: string,
  children: ReactNode,
): ReactElement<ChildProps> {
  if (!isValidElement<ChildProps>(children)) {
    throw new Error(`${part} asChild needs a single element child`);
  }
  return children;
}
