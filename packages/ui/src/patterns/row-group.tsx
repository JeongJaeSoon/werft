import { ChevronDown, ChevronRight } from "lucide-react";
import { type JSX, type ReactNode, useId, useState } from "react";

import { cn } from "../foundations/cn.ts";

/**
 * The name over rows that belong together, the same wherever rows are
 * grouped: 24 from the last row above to its words, 8 from them to its first
 * row, no line.
 */
export const GROUP_LABEL =
  "m-0 flex h-8 max-md:h-9 flex-none items-center gap-2 whitespace-nowrap font-semibold text-caption text-muted-foreground leading-4";

/** What stands over a group that is not the first. */
export const GROUP_BREAK = "mt-4";

export interface RowGroupProps {
  readonly label: ReactNode;
  readonly id?: string | undefined;
  /** The heading's level on its page. */
  readonly as?: "h2" | "h3" | undefined;
  /** In a list alone, never in a menu. */
  readonly count?: number | undefined;
  /** In a list alone: its rows fold away, and are mounted only while open. */
  readonly fold?:
    | { readonly open: boolean; readonly onToggle: () => void }
    | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

export function RowGroup({
  label,
  id,
  as: Heading = "h2",
  count,
  fold,
  className,
  children,
}: RowGroupProps): JSX.Element {
  const own = useId();
  const name = id ?? own;
  const Chevron = fold?.open ? ChevronDown : ChevronRight;
  const words = (
    <>
      <span id={name} className="min-w-0 truncate">
        {label}
      </span>
      {count === undefined ? null : (
        <span data-slot="row-group-count" className="font-normal tabular-nums">
          {count}
        </span>
      )}
    </>
  );
  return (
    <section
      data-slot="row-group"
      aria-labelledby={name}
      className={cn("min-w-0 not-first:mt-4", className)}
    >
      {fold ? (
        <Heading className="m-0">
          <button
            type="button"
            data-slot="row-group-label"
            aria-expanded={fold.open}
            onClick={fold.onToggle}
            // A finger's 44 reaches up, where there is nothing else to press.
            className={`${GROUP_LABEL} relative w-full cursor-pointer rounded-sm border-0 bg-transparent p-0 text-left hover:text-foreground max-lg:after:absolute max-lg:after:inset-x-0 max-lg:after:-top-3 max-lg:after:bottom-0 max-lg:after:content-['']`}
          >
            {words}
            <Chevron
              aria-hidden="true"
              strokeWidth={1.5}
              // Its drawn edge, not its box, ends where the times end.
              className={`ml-auto size-4 flex-none ${fold.open ? "-mr-[3.5px]" : "-mr-[5.5px]"}`}
            />
          </button>
        </Heading>
      ) : (
        <Heading data-slot="row-group-label" className={GROUP_LABEL}>
          {words}
        </Heading>
      )}
      {fold && !fold.open ? null : children}
    </section>
  );
}

/** A group that is open or folded by itself. */
export function FoldingRowGroup({
  folded = false,
  ...props
}: Omit<RowGroupProps, "fold"> & {
  /** Starts folded. */
  readonly folded?: boolean;
}): JSX.Element {
  const [open, setOpen] = useState(!folded);
  return (
    <RowGroup
      {...props}
      fold={{ open, onToggle: () => setOpen((was) => !was) }}
    />
  );
}
