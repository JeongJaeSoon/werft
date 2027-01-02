import type { ComponentProps, JSX } from "react";

import { cn } from "../foundations/cn.ts";
import { useFieldControl } from "./field.tsx";
import { FIELD_CLASS } from "./input.tsx";

/*
 * shadcn/ui new-york Textarea. Changed from upstream as Input is: Field wiring,
 * card background, no `dark:` variants, no transition under reduced motion.
 */
export function Textarea({
  className,
  ...props
}: ComponentProps<"textarea">): JSX.Element {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        FIELD_CLASS,
        "field-sizing-content flex max-h-64 min-h-16 w-full min-w-0 wrap-anywhere px-3 py-2 transition-[color,border-color] placeholder:text-subtle-foreground disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none",
        className,
      )}
      {...useFieldControl(props)}
    />
  );
}
