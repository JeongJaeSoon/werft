import {
  createContext,
  type JSX,
  type ReactNode,
  type Ref,
  useContext,
  useId,
} from "react";
import { createPortal } from "react-dom";

import { cn } from "../foundations/cn.ts";
import {
  type PhonePlaces,
  PhonePlacesProvider,
  usePhonePlaces,
} from "../foundations/phone-places.tsx";
import { usePageSays } from "./page-says.ts";

const PageIconContext = createContext<ReactNode>(null);

/** Hands every head below it the logo of the service the page connects. */
export function PageIconProvider({
  icon,
  children,
}: {
  readonly icon: ReactNode;
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <PageIconContext.Provider value={icon}>{children}</PageIconContext.Provider>
  );
}

type HeadPlace = "aside" | "description" | "actions";
export type PageHeadPlaces = Readonly<Record<HeadPlace, HTMLElement | null>>;
export const PageHeadContext = createContext<PageHeadPlaces | null>(null);

/**
 * Puts on the page's head what a screen knows only once it has read its data:
 * a connection's state beside the title, its numbers under it, the page's one
 * main button at the right end.
 */
export function PageHeadPart({
  at,
  children,
}: {
  readonly at: HeadPlace;
  readonly children: ReactNode;
}): ReactNode {
  const place = useContext(PageHeadContext)?.[at];
  return place ? createPortal(children, place) : null;
}

interface Said {
  /** The page's title, or its open tab, already says the section's title. */
  readonly said: boolean;
  /** What the section draws of its own; none once they are on the page's head. */
  readonly description?: ReactNode | undefined;
  readonly actions?: ReactNode | undefined;
  readonly onHead?: ReactNode | undefined;
}

/**
 * A section that shows no title has nothing for its description and link to
 * stand under, so they go under the page's title and its table starts where
 * every page's content does.
 */
export function useSaidSection(
  title: ReactNode,
  description: ReactNode,
  actions: ReactNode,
): Said {
  const said = usePageSays(title);
  const head = useContext(PageHeadContext);
  if (!said || !head || !(description || actions))
    return { said, description, actions };
  return {
    said,
    onHead: (
      <PageHeadPart at="description">
        {description} {actions}
      </PageHeadPart>
    ),
  };
}

const NO_PLACES: PageHeadPlaces = {
  aside: null,
  description: null,
  actions: null,
};

const NO_PHONE_PLACES: PhonePlaces = {
  title: null,
  under: null,
  actions: null,
  tabs: null,
};

/**
 * Around a page kept mounted out of sight: its `PageHeadPart`s are on the head,
 * and its tabs, title and actions on a phone's line on top, only while it shows.
 */
export function PageHeadWhile({
  shown,
  children,
}: {
  readonly shown: boolean;
  readonly children: ReactNode;
}): JSX.Element {
  const places = useContext(PageHeadContext);
  const phone = usePhonePlaces();
  return (
    <PageHeadContext.Provider value={shown ? places : NO_PLACES}>
      <PhonePlacesProvider value={shown ? phone : phone && NO_PHONE_PLACES}>
        {children}
      </PhonePlacesProvider>
    </PageHeadContext.Provider>
  );
}

const PageBreadcrumbContext = createContext<ReactNode>(undefined);
/** The open part of a page kept in parts: the title in place of the page's. */
export const PagePartTitleContext = createContext<string | undefined>(
  undefined,
);

export interface PageBreadcrumbProviderProps {
  /** A `PageBreadcrumb`, or what draws one when the page has a way up. */
  readonly breadcrumb: ReactNode;
  readonly children: ReactNode;
}

/**
 * Hands every `PageHeader` below it the breadcrumb a shell works out from the
 * address, so each screen need not build its own; a head's own `breadcrumb`
 * replaces it.
 */
export function PageBreadcrumbProvider({
  breadcrumb,
  children,
}: PageBreadcrumbProviderProps): JSX.Element {
  return (
    <PageBreadcrumbContext.Provider value={breadcrumb}>
      {children}
    </PageBreadcrumbContext.Provider>
  );
}

/**
 * The breadcrumb the shell handed down, for a screen that draws its own head
 * instead of a `PageHeader`. Put it right above the title: the line brings
 * its own 8px below.
 */
export function usePageBreadcrumb(): ReactNode {
  return useContext(PageBreadcrumbContext);
}

export interface PageHeaderProps {
  /** The page's one `h1`; a sidebar item's own page matches its wording. */
  readonly title: ReactNode;
  /**
   * Beside the title on its line but outside the heading, such as a state
   * tag, so the heading's name stays the page's name.
   */
  readonly titleAside?: ReactNode | undefined;
  /** Before the title, for what has a face of its own: an agent, a person; 32px. */
  readonly icon?: ReactNode | undefined;
  /** Receives where each `PageHeadPart` goes; `Page` fills it. */
  readonly placeRef?:
    | ((at: HeadPlace) => (element: HTMLElement | null) => void)
    | undefined;
  /** One line on what the page is for; screen readers hear it with the title. */
  readonly description?: ReactNode | undefined;
  /**
   * The page's own actions, such as its primary button; several sit in a
   * row (a view switch, then the primary button).
   */
  readonly actions?: ReactNode | undefined;
  /**
   * What stands for `actions` at the end of a phone's line on top, where a page
   * has several: the main one, and a `RowMenu` with the rest. Left out, that
   * line takes `actions`; `null` leaves it empty.
   */
  readonly phoneActions?: ReactNode | undefined;
  /**
   * A `PageBreadcrumb` on the line above the title: the way up from this
   * page, such as a detail screen's way back to its list. Left out, the head
   * takes the breadcrumb a `PageBreadcrumbProvider` above hands down; `null`
   * is a head with no line at all.
   */
  readonly breadcrumb?: ReactNode | undefined;
  /**
   * For a screen that hands focus to its title when the part of the page
   * that held it goes away; the title then takes `tabIndex={-1}`.
   */
  readonly titleRef?: Ref<HTMLHeadingElement> | undefined;
  /**
   * Below this breakpoint the actions go under the description, so the title
   * and description keep the full width.
   * `lg` for a head whose title needs more room beside its actions.
   * `wrap` for a head whose actions change in number and width, such as a
   * session's commands: no breakpoint, the title column keeps at least
   * 20rem (or the whole row when narrower) and the actions go under it
   * whenever the row cannot hold both.
   */
  readonly stackBelow?: "md" | "lg" | "wrap" | undefined;
  readonly className?: string | undefined;
}

const STACK = {
  md: {
    head: "md:flex-row md:items-start md:justify-between md:gap-4",
    title: "",
    actions:
      "md:mt-4 md:flex-none md:flex-nowrap md:group-has-[[data-slot=page-breadcrumb]]/head:mt-6",
  },
  lg: {
    head: "lg:flex-row lg:items-start lg:justify-between lg:gap-4",
    title: "",
    actions:
      "lg:mt-4 lg:flex-none lg:flex-nowrap lg:group-has-[[data-slot=page-breadcrumb]]/head:mt-6",
  },
  // The title grows from a 20rem basis and never gives that up, so the
  // actions wrap to the next line instead of squeezing it; a row of actions
  // wider than the page then wraps inside itself. Beside the title the
  // actions take almost none of the spare width (1 to the title's 999);
  // alone on their line they fill it, so an `ms-auto` item still reaches
  // the right edge as it did in the stacked column.
  wrap: {
    head: "flex-row flex-wrap items-start justify-between gap-x-4",
    title: "grow-[999] basis-80 min-w-[min(100%,20rem)]",
    actions: "grow max-w-full",
  },
} as const;

/**
 * The head of a console page: a breadcrumb line when the page has a way up, a
 * 24/32 title, a 13/20 description 4px under it, actions
 * on the right and no divider. From 768px the title starts at one height and
 * the content under it at another on every page, with or without a way up and
 * a description; a second line of description moves the content down.
 */
export function PageHeader({
  title: pageTitle,
  titleAside,
  icon,
  placeRef,
  description,
  actions,
  phoneActions = actions,
  breadcrumb,
  titleRef,
  stackBelow = "md",
  className,
}: PageHeaderProps): JSX.Element {
  const title = useContext(PagePartTitleContext) ?? pageTitle;
  const descriptionId = useId();
  const inherited = useContext(PageBreadcrumbContext);
  const logo = useContext(PageIconContext);
  const hasDescription =
    description !== undefined && description !== null && description !== "";
  const phone = usePhonePlaces();
  const lateActions = placeRef ? (
    <span ref={placeRef("actions")} data-head-part="" className="contents" />
  ) : null;
  const heading = (
    <h1
      ref={titleRef}
      tabIndex={titleRef ? -1 : undefined}
      className="m-0 min-w-0 text-balance wrap-anywhere font-semibold text-foreground text-title"
      aria-describedby={hasDescription || placeRef ? descriptionId : undefined}
    >
      {title}
    </h1>
  );
  return (
    <header
      data-slot="page-header"
      className={cn(
        "group/head mb-4 flex flex-col gap-4 md:mb-[var(--werft-space-page-head)] md:has-[[data-slot=page-breadcrumb]]:-mt-2",
        STACK[stackBelow].head,
        className,
      )}
    >
      <div
        className={cn(
          "flex min-w-0 flex-col md:min-h-18 md:pt-4 md:has-[[data-slot=page-breadcrumb]]:min-h-20 md:has-[[data-slot=page-breadcrumb]]:pt-0",
          STACK[stackBelow].title,
        )}
      >
        {breadcrumb === undefined ? inherited : breadcrumb}
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <div
            data-slot="page-title"
            className="flex min-w-0 items-start gap-3"
          >
            {icon || logo ? (
              <span
                data-slot="page-icon"
                aria-hidden="true"
                className={cn(
                  "grid size-8 flex-none place-items-center max-md:in-data-[phone-titled]:hidden",
                  !icon &&
                    "rounded-control bg-(--werft-color-tile) text-(--werft-color-tile-foreground) [&_svg]:size-4.5",
                )}
              >
                {icon || logo}
              </span>
            ) : null}
            {heading}
          </div>
          {titleAside ? (
            <span data-head-has="" className="contents">
              {titleAside}
            </span>
          ) : null}
          {placeRef ? (
            <span
              ref={placeRef("aside")}
              data-head-part=""
              className="contents"
            />
          ) : null}
        </div>
        {hasDescription || placeRef ? (
          <p
            id={descriptionId}
            data-head-has={hasDescription ? "" : undefined}
            className="m-0 mt-1 text-pretty text-description text-muted-foreground not-data-head-has:has-[>span:empty]:hidden"
          >
            {description}
            {placeRef ? (
              <>
                {" "}
                <span ref={placeRef("description")} data-head-part="" />
              </>
            ) : null}
          </p>
        ) : null}
      </div>
      {phone?.title ? createPortal(title, phone.title) : null}
      {phone?.actions
        ? createPortal(
            <>
              {phoneActions}
              {lateActions}
            </>,
            phone.actions,
          )
        : null}
      {phone === null && (actions || placeRef) ? (
        <div
          data-slot="page-actions"
          data-head-has={actions ? "" : undefined}
          className={cn(
            "flex flex-wrap items-center gap-2 not-data-head-has:has-[>span:empty]:hidden",
            STACK[stackBelow].actions,
          )}
        >
          {actions}
          {lateActions}
        </div>
      ) : null}
    </header>
  );
}
