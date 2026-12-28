import { ChevronRight } from "lucide-react";
import type { ComponentProps, JSX, MouseEvent, ReactNode } from "react";

import { cn } from "../foundations/cn.ts";
import {
  RowLines,
  RowLink,
  RowList,
  RowListItem,
  type RowListProps,
} from "../primitives/row-list.tsx";

export type OpenRowProps = Omit<ComponentProps<"li">, "title" | "children"> & {
  /** A ServiceMark or another tile, at the row's left. */
  readonly mark?: ReactNode | undefined;
  /** The button's name. */
  readonly title: string;
  /** After the title, outside the button's name. */
  readonly badge?: ReactNode | undefined;
  readonly description?: ReactNode | undefined;
  /**
   * Lets the description take a second line, for a choice explained in a
   * window. A list of names keeps to one, so its rows are all one height.
   */
  readonly wrap?: boolean | undefined;
  /** Nothing to open here; the description says why. */
  readonly disabled?: boolean | undefined;
  readonly onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
  /** In a joined list, whose frame clips an outline outside the row. */
  readonly inset?: boolean | undefined;
};

/**
 * A row that opens something as a whole: a mark, a name, one line under it,
 * and a chevron. Details, dates and buttons wait in what it opens.
 */
export function OpenRow({
  mark,
  title,
  badge,
  description,
  wrap = false,
  disabled = false,
  onOpen,
  inset = false,
  className,
  ...props
}: OpenRowProps): JSX.Element {
  return (
    <RowListItem
      {...props}
      opens={!disabled}
      data-slot="open-row"
      className={cn("flex-nowrap", disabled && "relative", className)}
    >
      {mark}
      <RowLines>
        <span className="flex min-w-0 items-center gap-2">
          <RowLink inset={inset}>
            <button
              type="button"
              // Not `disabled`: its reason is under it, for the keyboard too.
              aria-disabled={disabled || undefined}
              onClick={(event) => {
                if (!disabled) onOpen(event);
              }}
              className={cn(
                "min-w-0 cursor-pointer truncate border-0 bg-transparent p-0 text-left font-medium text-control text-inherit leading-5",
                disabled && "cursor-default text-muted-foreground",
              )}
            >
              {title}
            </button>
          </RowLink>
          {badge}
        </span>
        {description ? (
          <span
            className={cn(
              // The height a SettingRow's line has, which it may stand beside.
              "text-description text-muted-foreground leading-5!",
              wrap ? "wrap-anywhere" : "truncate",
            )}
          >
            {description}
          </span>
        ) : null}
      </RowLines>
      {disabled ? null : (
        <ChevronRight
          aria-hidden="true"
          className="size-4 flex-none text-subtle-foreground"
        />
      )}
    </RowListItem>
  );
}

/** OpenRows as the choices of a window, each in a frame of its own. */
export function ChoiceList(props: Omit<RowListProps, "variant">): JSX.Element {
  return <RowList variant="separate" {...props} />;
}
