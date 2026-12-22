import { cn } from "@werft-ai/ui";
import type { LucideIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

/**
 * One row of the outputs tab: what the session made, a file, a pull request
 * or a push, with its icon tile, its name on one line and what it is under
 * it. Rows of every kind look alike, so the tab reads as one list.
 */
export function OutputRow({
  icon: Icon,
  iconTone,
  title,
  meta,
  note,
  aside,
  className,
  ...props
}: Omit<ComponentProps<"li">, "title"> & {
  readonly icon: LucideIcon;
  /** The icon's colour when it says a state, such as a merged pull request. */
  readonly iconTone?: string | undefined;
  readonly title: ReactNode;
  readonly meta?: ReactNode;
  /** Lines under the meta, such as why a push failed. */
  readonly note?: ReactNode;
  /** At the row's right end, such as a download or a ⋯ menu. */
  readonly aside?: ReactNode;
}) {
  return (
    <li
      data-slot="output-row"
      className={cn(
        "flex min-h-[var(--werft-row-min-height)] min-w-0 items-center gap-3 border-b py-2.5",
        className,
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className="grid size-8 flex-none place-items-center rounded-control bg-(--werft-color-tile) text-(--werft-color-tile-foreground)"
      >
        <Icon
          className={cn("size-4", iconTone)}
          strokeWidth={1.5}
          aria-hidden="true"
        />
      </span>
      <span
        data-slot="output-row-lines"
        className="flex min-w-0 flex-1 flex-col gap-0.5"
      >
        <span className="min-w-0 truncate font-medium text-control">
          {title}
        </span>
        {meta ? (
          <span className="min-w-0 text-caption text-muted-foreground [overflow-wrap:anywhere]">
            {meta}
          </span>
        ) : null}
        {note}
      </span>
      {aside ? (
        <span className="flex flex-none items-center gap-1">{aside}</span>
      ) : null}
    </li>
  );
}

/** The list OutputRows sit in. */
export function OutputRows({ className, ...props }: ComponentProps<"ul">) {
  return (
    <ul
      data-slot="output-rows"
      className={cn("m-0 flex min-w-0 list-none flex-col p-0", className)}
      {...props}
    />
  );
}
