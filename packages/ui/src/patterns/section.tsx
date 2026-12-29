import { type ComponentProps, type JSX, type ReactNode, useId } from "react";

import { cn } from "../foundations/cn.ts";
import { usePageSays } from "./page-says.ts";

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
  description,
  actions,
  titleProps,
  className,
  children,
  ...props
}: SectionProps): JSX.Element {
  const titleId = useId();
  const said = usePageSays(title);
  return (
    <section
      data-slot="section"
      aria-labelledby={titleId}
      className={className}
      {...props}
    >
      <div
        className={cn(
          "mb-3 flex justify-between gap-3",
          !said && "min-h-8",
          said && !badge && !description && !actions && "sr-only",
          // Beside a description the actions stay on the title's line.
          description ? "items-start" : "items-center",
        )}
      >
        <div className="flex min-w-0 flex-col gap-1">
          <div
            className={cn(
              "flex flex-wrap items-center gap-x-2",
              said && !badge && "sr-only",
            )}
          >
            <Heading
              {...titleProps}
              id={titleId}
              className={cn(
                "m-0 font-semibold text-part tracking-[-0.01em]",
                said && "sr-only",
                titleProps?.className,
              )}
            >
              {title}
            </Heading>
            {badge}
          </div>
          {description ? (
            <p className="m-0 text-pretty text-description text-muted-foreground leading-5">
              {description}
            </p>
          ) : null}
        </div>
        {actions ? (
          // The head is 32px tall, so an `sm` button here takes its height too.
          <div className="flex flex-none items-center gap-2 [&_[data-werft-button][data-size=sm]]:h-[var(--werft-control-height)] [&_[data-werft-button][data-size=sm]]:px-3">
            {actions}
          </div>
        ) : null}
      </div>
      {children}
    </section>
  );
}
