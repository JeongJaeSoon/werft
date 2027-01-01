import type { ComponentProps, JSX } from "react";

import { cn } from "../foundations/cn.ts";
import { withLeading } from "./leading.ts";

const TEXT_VARIANT = {
  // The text itself, 14px on a 20px line.
  body: { size: "text-control", leading: "leading-5", tone: "text-foreground" },
  // Notes, the same size in a fainter colour: what explains the line above.
  sub: {
    size: "text-description",
    leading: "leading-5",
    tone: "text-muted-foreground",
  },
  // When and who.
  meta: {
    size: "text-description",
    leading: "leading-5",
    tone: "text-subtle-foreground",
  },
} as const;

export type TextProps = ComponentProps<"p"> & {
  readonly as?: "p" | "span" | "div" | undefined;
  readonly variant?: keyof typeof TEXT_VARIANT | undefined;
  /** 500 in the foreground colour. */
  readonly weight?: "medium" | undefined;
  /** The mono face, on the variant's line. */
  readonly mono?: boolean | undefined;
  /** Figures of one width, for columns of numbers. */
  readonly numeric?: boolean | undefined;
  /** One line, cut with an ellipsis. */
  readonly truncate?: boolean | undefined;
};

export function Text({
  as: Tag = "p",
  variant = "body",
  weight,
  mono = false,
  numeric = false,
  truncate = false,
  className,
  ...props
}: TextProps): JSX.Element {
  const { size, leading, tone } = TEXT_VARIANT[variant];
  return (
    <Tag
      data-slot="text"
      data-variant={variant}
      className={withLeading(
        cn(
          "m-0",
          mono ? "font-mono text-description" : size,
          weight === "medium" ? "font-medium text-foreground" : "font-normal",
          weight === "medium" ? null : tone,
          numeric && "tabular-nums",
          truncate && "min-w-0 truncate",
          // An inline span has no box to clip; align-bottom keeps it on the
          // line's baseline once overflow is hidden.
          truncate && Tag === "span" && "inline-block max-w-full align-bottom",
          className,
        ),
        leading,
      )}
      {...props}
    />
  );
}
