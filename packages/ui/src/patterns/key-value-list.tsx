import {
  type ComponentProps,
  Fragment,
  type JSX,
  type Key,
  type ReactNode,
} from "react";

import { cn } from "../foundations/cn.ts";

export interface KeyValueItem {
  readonly label: ReactNode;
  readonly value: ReactNode;
  /** A stable React key when labels are not unique strings. */
  readonly id?: Key | undefined;
}

/**
 * `list`: label left, value right, 4px apart, for a card's summary. `grid`: a
 * 140px label column, for a detail page.
 */
type KeyValueListLayout =
  | {
      readonly variant: "grid";
      /** Below the `sm` breakpoint each value goes under its label. */
      readonly stack?: "sm" | undefined;
    }
  | {
      readonly variant?: "list" | undefined;
      readonly stack?: undefined;
    };

export type KeyValueListProps = Omit<ComponentProps<"dl">, "children"> &
  KeyValueListLayout & {
    readonly items: readonly KeyValueItem[];
  };

/** Labelled values as a `<dl>`, in either of two layouts. */
export function KeyValueList({
  items,
  variant = "list",
  stack,
  className,
  ...props
}: KeyValueListProps): JSX.Element {
  const keyOf = (item: KeyValueItem, index: number): Key =>
    item.id ?? (typeof item.label === "string" ? item.label : index);
  if (variant === "grid") {
    return (
      <dl
        data-slot="key-value-list"
        data-variant="grid"
        data-stack={stack}
        className={cn(
          "m-0 grid grid-cols-[140px_minmax(0,1fr)] items-start gap-x-4 gap-y-1 text-control [&>dd]:min-h-6 [&>dt]:leading-6",
          stack === "sm" &&
            "grid-cols-1 gap-y-1 sm:grid-cols-[140px_minmax(0,1fr)] sm:gap-y-1",
          className,
        )}
        {...props}
      >
        {items.map((item, index) => (
          <Fragment key={keyOf(item, index)}>
            <dt className="text-subtle-foreground">{item.label}</dt>
            <dd className="m-0 flex min-w-0 flex-wrap items-center gap-2">
              {item.value}
            </dd>
          </Fragment>
        ))}
      </dl>
    );
  }
  return (
    <dl
      data-slot="key-value-list"
      data-variant="list"
      className={cn("m-0 flex flex-col gap-1", className)}
      {...props}
    >
      {items.map((item, index) => (
        <div
          key={keyOf(item, index)}
          className="flex min-h-6 items-center justify-between gap-3 text-control"
        >
          <dt className="flex-none whitespace-nowrap text-subtle-foreground">
            {item.label}
          </dt>
          <dd className="m-0 inline-flex min-w-0 items-center justify-end gap-2 text-right tabular-nums">
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
