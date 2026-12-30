import type { ComponentProps, JSX } from "react";

import { cn } from "../foundations/cn.ts";
import { useFieldControl } from "./field.tsx";

/*
 * shadcn/ui new-york Input. Changed from upstream: inside a Field it takes the
 * Field's id and ARIA (field.tsx), the background is the card surface instead
 * of transparent so it reads on the canvas, there are no `dark:` variants, and
 * transitions stop under reduced motion.
 */

/**
 * The edge of a field, the same for an input, a textarea and a select: the
 * control shadow at rest, a line under the pointer or when invalid. What is
 * typed in is 16px on a phone; under that iOS zooms the page on focus. A field
 * of one line also takes `werft-line-field` (styles.css): it cannot hold a
 * TOUCH_CLASS layer.
 */
export const FIELD_CLASS =
  "rounded-control border border-transparent bg-card text-control shadow-control enabled:not-aria-invalid:hover:border-subtle-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring aria-invalid:border-destructive";

export function Input({
  className,
  type,
  ...props
}: ComponentProps<"input">): JSX.Element {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        FIELD_CLASS,
        "werft-line-field h-[var(--werft-control-height)] w-full min-w-0 px-3 py-0 transition-[color,border-color] selection:bg-primary selection:text-primary-foreground file:inline-flex file:h-[var(--werft-control-height-sm)] file:border-0 file:bg-transparent file:font-medium file:text-control file:text-foreground placeholder:text-subtle-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none",
        className,
      )}
      {...useFieldControl(props)}
    />
  );
}
