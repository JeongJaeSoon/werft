import {
  type FormEvent,
  type JSX,
  type ReactNode,
  type Ref,
  useId,
} from "react";

import { cn } from "../foundations/cn.ts";
import { RowList } from "../primitives/row-list.tsx";
import { usePageSays } from "./page-says.ts";

export interface SettingsSectionProps {
  /** A fragment others link to. */
  readonly id?: string | undefined;
  /**
   * -1 for a page whose section list moves focus to the section itself, so
   * a screen reader starts at its name.
   */
  readonly tabIndex?: -1 | undefined;
  /** Added to the section, e.g. a scroll margin under a sticky header. */
  readonly className?: string | undefined;
  readonly title: string;
  /** `h3` under a page whose own sections are `h2`. */
  readonly titleAs?: "h2" | "h3" | undefined;
  /** After the title, outside the heading's name: a count. */
  readonly badge?: ReactNode | undefined;
  readonly description?: ReactNode | undefined;
  readonly titleRef?: Ref<HTMLHeadingElement> | undefined;
  readonly descriptionId?: string | undefined;
  /**
   * The section's main action (an "add" button), on the right of the title
   * row so it reads as belonging to this section's list. Buttons here all
   * take the title row's height and padding, `sm` ones too, so a primary
   * and an outline button side by side or in two sections stay one size.
   */
  readonly actions?: ReactNode | undefined;
  /**
   * Draws the body in one card, for content that is not already a framed
   * table or row list (a form, a paragraph, an empty state).
   */
  readonly box?: boolean | undefined;
  /** SettingRows in their own card under the body. */
  readonly rows?: ReactNode | undefined;
  /** What a button in the rows was pressed to read, under them. */
  readonly result?: ReactNode | undefined;
  readonly foot?: ReactNode | undefined;
  /** Wraps the body, rows and foot in a form. */
  readonly onSubmit?: ((event: FormEvent) => void) | undefined;
  readonly children?: ReactNode | undefined;
}

/**
 * A settings page's block: a title and an optional description with no rule
 * under them, then the body, a joined list of SettingRows and a foot.
 */
export function SettingsSection({
  id,
  tabIndex,
  className,
  title,
  titleAs: Heading = "h2",
  badge,
  description,
  descriptionId,
  titleRef,
  actions,
  box = false,
  rows,
  result,
  foot,
  onSubmit,
  children,
}: SettingsSectionProps): JSX.Element {
  const titleId = useId();
  const said = usePageSays(title);
  const content = (
    <>
      {children && box ? (
        <div className="flex min-w-0 flex-col gap-4 rounded-card bg-card p-4 shadow-card">
          {children}
        </div>
      ) : (
        children
      )}
      {rows ? (
        <RowList variant="joined" aria-labelledby={titleId}>
          {rows}
        </RowList>
      ) : null}
      {result}
      {foot ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          {foot}
        </div>
      ) : null}
    </>
  );
  return (
    <section
      id={id}
      tabIndex={tabIndex}
      aria-labelledby={titleId}
      // A page may zero the row padding so unframed rows sit on its edge;
      // the section's rows and tables are in a box, which needs it back.
      className={cn(
        "flex min-w-0 flex-col gap-(--werft-space-heading) [--werft-row-padding-x:var(--werft-space-4)]",
        tabIndex === -1 && "outline-none",
        className,
      )}
    >
      <div
        className={cn(
          "flex flex-col gap-1",
          // With no title to stand under, the description takes its line.
          said &&
            (badge || actions) &&
            "md:flex-row-reverse md:items-center md:justify-between md:gap-3",
          said && !badge && !actions && !description && "sr-only",
        )}
      >
        {/* Wraps so a wide action (a select, several buttons) drops under the
            title at 390px instead of pushing the page sideways. */}
        <div
          className={cn(
            "flex flex-wrap items-center gap-x-3 gap-y-2",
            said ? "flex-none" : "min-h-8 justify-between",
            said && !badge && !actions && "sr-only",
          )}
        >
          <div
            className={cn(
              "flex min-w-0 items-center gap-2",
              said && !badge && "sr-only",
            )}
          >
            <Heading
              id={titleId}
              ref={titleRef}
              tabIndex={titleRef ? -1 : undefined}
              className={cn(
                "m-0 font-semibold text-part tracking-[-0.01em]",
                said && "sr-only",
              )}
            >
              {title}
            </Heading>
            {badge}
          </div>
          {actions ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2 [&_[data-werft-button][data-size=sm]]:h-[var(--werft-control-height)] [&_[data-werft-button][data-size=sm]]:px-3">
              {actions}
            </div>
          ) : null}
        </div>
        {description ? (
          <div
            id={descriptionId}
            className="m-0 text-pretty text-description text-muted-foreground leading-5"
          >
            {description}
          </div>
        ) : null}
      </div>
      {onSubmit ? (
        // noValidate: the server owns the limits and says why it refused.
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          {content}
        </form>
      ) : (
        content
      )}
    </section>
  );
}
