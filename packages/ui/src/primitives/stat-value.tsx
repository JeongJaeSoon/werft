import { Slot } from "@radix-ui/react-slot";
import type { ComponentProps, JSX, ReactNode } from "react";

import { cn } from "../foundations/cn.ts";

export type StatValueProps = ComponentProps<"span"> & {
  /** Render the single child (a `<p>`, a `<dd>`) as the figure. */
  readonly asChild?: boolean;
};

/*
 * A headline figure: the text face at the number size, semibold and tight,
 * with tabular digits so a changing count does not shift its row. Only the
 * figure; a unit beside it is small and grey.
 */
export function StatValue({
  className,
  asChild = false,
  ...props
}: StatValueProps): JSX.Element {
  const Comp = asChild ? Slot : "span";
  return (
    <Comp
      data-slot="stat-value"
      className={cn("font-semibold text-number tabular-nums", className)}
      {...props}
    />
  );
}

/** A figure's text with its units small and grey: "3시간 14분", "7.6M". */
export function StatText({
  children,
}: {
  readonly children: string;
}): ReactNode {
  // Words in place of a figure keep its size.
  if (!/\d/.test(children)) return children;
  return children.split(/([^\d.,$<\s-]+)/).map((part, index) =>
    index % 2 === 0 ? (
      part
    ) : (
      <span
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text, in order
        key={index}
        data-slot="stat-unit"
        className="ml-0.5 font-normal text-control text-subtle-foreground leading-none"
      >
        {part}
      </span>
    ),
  );
}
