import { ChevronDown } from "lucide-react";
import type { JSX, ReactNode } from "react";

import { cn } from "../foundations/cn.ts";

export interface FoldProps {
  /** What the press opens: "Details", or the name of what is inside. */
  readonly label: ReactNode;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

/**
 * The rest of a description under one press. Closed, the browser keeps the
 * inside from the keyboard and from screen readers. Never in a `<p>`.
 */
export function Fold({ label, className, children }: FoldProps): JSX.Element {
  return (
    <details
      data-slot="fold"
      className={cn(
        "group/fold min-w-0 text-description text-muted-foreground leading-5",
        className,
      )}
    >
      <summary className="flex min-h-6 w-fit cursor-pointer list-none items-center gap-1 rounded-sm hover:text-foreground max-md:min-h-11 max-md:min-w-11 [&::-webkit-details-marker]:hidden">
        {label}
        <ChevronDown
          strokeWidth={1.5}
          aria-hidden="true"
          className="size-3.5 transition-transform group-open/fold:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className="mt-1">{children}</div>
    </details>
  );
}
