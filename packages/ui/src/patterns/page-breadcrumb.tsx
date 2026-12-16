import { ChevronRight } from "lucide-react";
import { Children, Fragment, type JSX, type ReactNode } from "react";

import { cn } from "../foundations/cn.ts";
import { Link, type LinkProps } from "../primitives/link.tsx";

export interface PageBreadcrumbProps {
  /** The landmark's name, such as "위치". */
  readonly label: string;
  /**
   * The crumbs up the way, nearest last: `PageBreadcrumbLink`s, or plain
   * words for a level that is no page of its own.
   */
  readonly children: ReactNode;
  readonly className?: string | undefined;
}

/**
 * The way up from a page, on the line above its title (`PageHeader`'s
 * `breadcrumb`): parents only, since the title under it names the page
 * itself. The way back is a crumb, not a button, so the head's actions stay
 * the page's own. The 8px under the line is the line's, so a head without one
 * keeps no gap.
 */
export function PageBreadcrumb({
  label,
  children,
  className,
}: PageBreadcrumbProps): JSX.Element {
  const crumbs = Children.toArray(children);
  return (
    <nav
      data-slot="page-breadcrumb"
      aria-label={label}
      className={cn("mb-2 min-w-0", className)}
    >
      <ol className="m-0 flex min-w-0 list-none flex-wrap items-center gap-x-1 p-0 text-caption text-subtle-foreground leading-4">
        {crumbs.map((crumb, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: crumbs are positional
          <Fragment key={index}>
            {index > 0 ? (
              <li aria-hidden="true" className="flex">
                <ChevronRight className="size-3" />
              </li>
            ) : null}
            <li className="min-w-0">{crumb}</li>
          </Fragment>
        ))}
      </ol>
    </nav>
  );
}

export type PageBreadcrumbLinkProps = Omit<LinkProps, "variant">;

/** A crumb up the way; `asChild` takes a router link. */
export function PageBreadcrumbLink({
  className,
  ...props
}: PageBreadcrumbLinkProps): JSX.Element {
  return (
    <Link
      className={cn(
        "font-normal text-subtle-foreground hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}
