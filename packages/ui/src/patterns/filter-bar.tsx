import type { ComponentProps, JSX } from "react";

import { cn } from "../foundations/cn.ts";

/**
 * What narrows the list under it: SearchInput, SegmentedControl, NativeSelect,
 * buttons. One line that wraps; on a phone the search and the segments take a
 * line each and the rest stand two to a line. The bar sets every width
 * (styles.css), so its parts carry none.
 */
export function FilterBar({
  className,
  ...props
}: ComponentProps<"div">): JSX.Element {
  return (
    <div
      data-slot="filter-bar"
      // Room between two lines for a finger on each (touch.ts).
      className={cn(
        "flex flex-wrap items-center gap-2 max-lg:gap-y-3",
        className,
      )}
      {...props}
    />
  );
}
