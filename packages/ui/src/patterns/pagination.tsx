import type { JSX, ReactNode } from "react";

import { cn } from "../foundations/cn.ts";
import { Button } from "../primitives/button.tsx";

export interface PaginationMessages {
  /** The nav's name, e.g. "페이지 이동". */
  readonly label: string;
  readonly previous: string;
  readonly next: string;
}

export interface PaginationProps {
  /** Which rows are shown, "242개 가운데 1–12"; announced when it changes. */
  readonly range?: ReactNode;
  /** Goes a page back; left out on the first. */
  readonly onPrevious?: (() => void) | undefined;
  /** Goes a page on; left out on the last. */
  readonly onNext?: (() => void) | undefined;
  readonly messages: PaginationMessages;
  readonly className?: string | undefined;
}

/**
 * Under a list too long for one page: which of its rows these are, and the way
 * to the ones before and after. Draw it only when there is another page. The
 * buttons are aria-disabled at the ends, not disabled, so the keyboard stays
 * on "next" when it reaches the last page.
 */
export function Pagination({
  range,
  onPrevious,
  onNext,
  messages,
  className,
}: PaginationProps): JSX.Element {
  const step = (label: string, go: (() => void) | undefined) => (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="min-w-16 aria-disabled:opacity-45"
      aria-disabled={go === undefined || undefined}
      onClick={() => go?.()}
    >
      {label}
    </Button>
  );
  return (
    <div
      data-slot="pagination"
      className={cn(
        "mt-4 flex min-h-8 w-full items-center justify-between gap-3",
        className,
      )}
    >
      <p
        aria-live="polite"
        className="m-0 min-w-0 text-description text-subtle-foreground tabular-nums"
      >
        {range}
      </p>
      <nav aria-label={messages.label} className="flex flex-none gap-2">
        {step(messages.previous, onPrevious)}
        {step(messages.next, onNext)}
      </nav>
    </div>
  );
}
