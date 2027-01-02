import { cn, SearchInput, type SearchInputProps } from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

export interface ListToolbarProps {
  /**
   * The list's categories on the left, usually a SegmentedControl with
   * counts.
   */
  readonly filter: ReactNode;
  /** Secondary filters, usually FilterMenu chips, first on the right. */
  readonly filters?: ReactNode;
  /** How the list is drawn (cards or table). */
  readonly view?: ReactNode;
  /** The search field, last on the right. */
  readonly search?: SearchInputProps | undefined;
  readonly className?: string | undefined;
}

/*
 * The list toolbar of the session and agent lists: categories on the left;
 * on the right the chips, the view switch, then the search. Every control is
 * 32px with the control corner and the input edge. The search keeps a fixed
 * 260px beside the categories; below `sm` the right group takes its own
 * full-width row and the search fills what the others leave. From `lg` it
 * is one row: the categories give way (a scrolling SegmentedControl scrolls)
 * and the right group keeps its width.
 */
export function ListToolbar({
  filter,
  filters,
  view,
  search,
  className,
}: ListToolbarProps): JSX.Element {
  return (
    <div
      data-slot="list-toolbar"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 lg:flex-nowrap",
        className,
      )}
    >
      {filter}
      {filters || search || view ? (
        <div
          data-slot="list-toolbar-end"
          className="ml-auto flex w-full items-center gap-2 sm:w-auto lg:shrink-0"
        >
          {filters}
          {view}
          {search ? (
            <SearchInput
              {...search}
              wrapperClassName={cn(
                "min-w-0 max-w-none flex-1 sm:w-[260px] sm:flex-none",
                search.wrapperClassName,
              )}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
