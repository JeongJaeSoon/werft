import { type ComponentProps, type JSX, type ReactNode, useId } from "react";

import { cn } from "../foundations/cn.ts";
import { useSaidSection } from "./page-header.tsx";

/** The words that name a part of a page. */
export const PART_TITLE = "m-0 font-semibold text-part tracking-[-0.01em]";

export type SectionProps = Omit<ComponentProps<"section">, "title"> & {
  readonly title: ReactNode;
  /** The heading level; `h2` under a page's `h1`. */
  readonly titleAs?: "h2" | "h3" | "h4" | undefined;
  /** A Badge after the title, outside the heading's name. */
  readonly badge?: ReactNode | undefined;
  /** One meta line under the title. */
  readonly description?: ReactNode | undefined;
  /** The section's own actions, on the right of its head. */
  readonly actions?: ReactNode | undefined;
  /** Passed to the heading, e.g. a ref and `tabIndex={-1}` to move focus there. */
  readonly titleProps?:
    | Omit<ComponentProps<"h2">, "id" | "children" | "dangerouslySetInnerHTML">
    | undefined;
};

/**
 * A titled block of a page: head 32px tall like SettingsSection's, 12px above
 * the content. The space between sections is the page's.
 */
export function Section({
  title,
  titleAs: Heading = "h2",
  badge,
  description: words,
  actions: buttons,
  titleProps,
  className,
  children,
  ...props
}: SectionProps): JSX.Element {
  const titleId = useId();
  const { said, description, actions, onHead } = useSaidSection(
    title,
    words,
    buttons,
  );
  return (
    <section
      data-slot="section"
      aria-labelledby={titleId}
      className={className}
      {...props}
    >
      {onHead}
      <div
        className={cn(
          "mb-3 flex justify-between gap-3",
          said && !badge && !description && !actions && "sr-only",
          // Beside a description the actions stay on the title's line.
          description ? "items-start" : "items-center",
        )}
      >
        <div className="flex min-w-0 flex-col gap-1">
          <div
            className={cn(
              "flex flex-wrap items-center gap-x-2",
              !said && "min-h-6",
              said && !badge && "sr-only",
            )}
          >
            <Heading
              {...titleProps}
              id={titleId}
              className={cn(
                PART_TITLE,
                said && "sr-only",
                titleProps?.className,
              )}
            >
              {title}
            </Heading>
            {badge}
          </div>
          {description ? (
            <p className="m-0 text-pretty text-description text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
        {actions ? (
          <div
            className={cn(
              "-my-1 max-md:-my-1.5 flex flex-none items-center gap-2",
              description && "max-md:mb-0",
            )}
          >
            {actions}
          </div>
        ) : null}
      </div>
      {children}
    </section>
  );
}
