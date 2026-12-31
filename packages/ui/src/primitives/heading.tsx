import type { ComponentProps, JSX } from "react";

import { cn } from "../foundations/cn.ts";
import { withLeading } from "./leading.ts";

// A page title 24px, a part's title 16px, the title of a card inside one 14px.
const HEADING_SIZE = {
  title: { size: "text-title", leading: "leading-8" },
  section: { size: "text-part", leading: "leading-6" },
  card: { size: "text-control", leading: "leading-5" },
} as const;

export type HeadingProps = ComponentProps<"h2"> & {
  /** The element, h1-h6: where it sits in the page's outline. */
  readonly level?: 1 | 2 | 3 | 4 | 5 | 6 | undefined;
  /** How it looks, apart from the level. Left out, an h3 and below is a `card`. */
  readonly size?: keyof typeof HEADING_SIZE | undefined;
};

export function Heading({
  level = 2,
  size = level > 2 ? "card" : "section",
  className,
  ...props
}: HeadingProps): JSX.Element {
  const Tag = `h${level}` as const;
  return (
    <Tag
      data-slot="heading"
      data-size={size}
      className={withLeading(
        cn(
          "m-0 text-balance font-semibold text-foreground",
          HEADING_SIZE[size].size,
          className,
        ),
        HEADING_SIZE[size].leading,
      )}
      {...props}
    />
  );
}
