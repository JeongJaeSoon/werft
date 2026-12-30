import * as SwitchPrimitive from "@radix-ui/react-switch";
import type { ComponentProps, JSX } from "react";

import { cn } from "../foundations/cn.ts";
import { hearPresses } from "../foundations/pressed.ts";
import { TOUCH_CLASS } from "../foundations/touch.ts";
import { useFieldControl } from "./field.tsx";

export type SwitchProps = ComponentProps<typeof SwitchPrimitive.Root>;

/*
 * shadcn/ui new-york Switch. Changed from upstream: Field wiring (a FieldLabel
 * names it, a FieldDescription describes it), a track sized per screen width
 * (tokens.css), the console's focus outline instead of a ring, the on
 * track in `control-checked` and the off track in `control-unchecked` (both 3:1 against
 * the card), a card thumb, no thumb shadow and no `dark:` variants. The state
 * is `aria-checked`; any "on"/"off" words belong to the caller, outside.
 * `disabled` keeps each state's colour, faded to 0.5 like every control.
 * `aria-disabled` fades the same but keeps focus and only refuses the
 * toggle, with a spinner in the thumb, for a switch that is busy saving
 * rather than withheld.
 */
export function Switch({
  className,
  onClick,
  ...props
}: SwitchProps): JSX.Element {
  hearPresses();
  const busy =
    props["aria-disabled"] === true || props["aria-disabled"] === "true";
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "peer inline-flex h-(--werft-switch-height) w-(--werft-switch-width) shrink-0 items-center rounded-full border-2 border-transparent transition-[background-color] duration-[var(--werft-motion-fast)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring aria-disabled:cursor-progress aria-disabled:opacity-50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-control-checked data-[state=unchecked]:bg-control-unchecked data-[state=checked]:enabled:not-aria-disabled:hover:bg-control-checked/80 data-[state=unchecked]:enabled:not-aria-disabled:hover:bg-subtle-foreground motion-reduce:transition-none",
        TOUCH_CLASS,
        className,
      )}
      onClick={(event) => {
        onClick?.(event);
        // Radix skips its toggle when the click's default is prevented.
        if (busy) event.preventDefault();
      }}
      {...useFieldControl(props)}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="group pointer-events-none relative flex size-[calc(var(--werft-switch-height)-4px)] items-center justify-center rounded-full bg-card transition-transform duration-[var(--werft-motion-fast)] data-[state=checked]:translate-x-[calc(var(--werft-switch-width)-var(--werft-switch-height))] data-[state=unchecked]:translate-x-0 motion-reduce:transition-none"
      >
        {busy && (
          <span
            data-slot="switch-spinner"
            aria-hidden="true"
            // Out of the flow: in it, it is the line's baseline, and the
            // switch drops 2px in a table's cell.
            className="absolute inset-0 m-auto size-2.5 animate-spin rounded-full border-[1.5px] border-input border-r-transparent group-data-[state=checked]:border-control-checked group-data-[state=checked]:border-r-transparent motion-reduce:animate-none"
          />
        )}
      </SwitchPrimitive.Thumb>
    </SwitchPrimitive.Root>
  );
}
