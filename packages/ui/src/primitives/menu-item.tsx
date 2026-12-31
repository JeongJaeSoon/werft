import { Slot } from "@radix-ui/react-slot";
import type { ComponentProps, JSX } from "react";

import { cn } from "../foundations/cn.ts";

type MenuItemBase = Omit<ComponentProps<"button">, "type"> & {
  /** `danger` for an item that removes or revokes. */
  readonly tone?: "default" | "danger" | undefined;
};

export type MenuItemProps =
  | (MenuItemBase & { readonly asChild?: false | undefined })
  | (Omit<MenuItemBase, "disabled"> & {
      /**
       * Render the single child (a link) as the item. A link has no
       * `disabled` state: withhold it with `aria-disabled` and stop its click.
       */
      readonly asChild: true;
      readonly disabled?: never;
    });

/*
 * One choice in a popover menu: a 32px row (44px where a finger presses it)
 * with the control's corner and type. The pointer and the keyboard land on the same hover surface; the
 * keyboard also gets the focus outline drawn inside the row, so it never
 * spills past the menu's edge. A withheld item (disabled, or aria-disabled
 * so it keeps its place in the arrow order) fades to 0.5 and does not hover.
 * The menu owns its role, keys and closing; the item is only the row.
 */
export function MenuItem({
  className,
  asChild = false,
  tone = "default",
  ...props
}: MenuItemProps): JSX.Element {
  const Comp = asChild ? Slot : "button";
  return (
    <Comp
      data-slot="menu-item"
      data-tone={tone}
      {...(asChild ? {} : { type: "button" as const })}
      className={cn(
        "flex h-[var(--werft-control-height)] w-full items-center gap-2 max-lg:h-11 rounded-control border-0 bg-transparent px-2 text-start text-control text-foreground no-underline transition-[background-color] not-disabled:not-aria-disabled:hover:bg-hover focus-visible:bg-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus-ring disabled:opacity-50 aria-disabled:opacity-50 motion-reduce:transition-none [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0",
        tone === "danger" && "text-destructive",
        className,
      )}
      {...props}
    />
  );
}
