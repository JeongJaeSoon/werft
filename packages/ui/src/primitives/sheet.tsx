import { Content } from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ComponentProps, JSX } from "react";
import { useRef } from "react";

import { cn } from "../foundations/cn.ts";
import { Button } from "./button.tsx";
import {
  Dialog,
  DialogClose,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
} from "./dialog.tsx";

/*
 * A sheet for narrow screens: the Radix dialog with its focus trap, Escape
 * and scroll lock. From the bottom edge it is the console's phone sheet (top
 * corners 16px, up to 80% of the screen tall); from the right it is the
 * tablet's 344px side drawer, which leaves the page undimmed.
 */

export function Sheet(props: ComponentProps<typeof Dialog>): JSX.Element {
  return <Dialog {...props} />;
}

export function SheetTrigger(
  props: ComponentProps<typeof DialogTrigger>,
): JSX.Element {
  return <DialogTrigger data-slot="sheet-trigger" {...props} />;
}

export type SheetContentProps = Omit<
  ComponentProps<typeof Content>,
  "title"
> & {
  /** Shown in the sheet's head and names the dialog. */
  readonly title: string;
  /** The close button's accessible name, in the screen's language. */
  readonly closeLabel: string;
  readonly side?: "bottom" | "right" | undefined;
  /**
   * Off when the contents carry their own head (a panel's tabs): the title
   * then only names the dialog, and the head keeps the close button alone.
   */
  readonly showTitle?: boolean | undefined;
};

export function SheetContent({
  title,
  closeLabel,
  side = "bottom",
  showTitle = true,
  className,
  children,
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...props
}: SheetContentProps): JSX.Element {
  /*
   * Radix gives focus back to its Trigger. A sheet a screen opens itself (a
   * picked row on a phone) has none, so focus would fall to <body>; what held
   * focus when the sheet opened gets it back instead.
   */
  const opener = useRef<HTMLElement | null>(null);
  return (
    <DialogPortal>
      {/* Radix locks the page's scroll from the overlay, so the drawer keeps one, clear. */}
      <DialogOverlay
        className={side === "right" ? "bg-transparent" : undefined}
      />
      <Content
        data-slot="sheet"
        data-side={side}
        aria-modal="true"
        aria-describedby={undefined}
        className={cn(
          "fixed z-50 overflow-y-auto bg-background px-4 text-foreground outline-none",
          side === "right"
            ? "inset-y-0 right-0 w-[21.5rem] border-l pb-4 shadow-pop"
            : "inset-x-0 bottom-0 max-h-[80vh] rounded-t-(--werft-radius-sheet) pb-6",
          showTitle ? "pt-2" : "pt-1",
          className,
        )}
        onOpenAutoFocus={(event) => {
          const active = document.activeElement;
          opener.current =
            active instanceof HTMLElement && active !== document.body
              ? active
              : null;
          onOpenAutoFocus?.(event);
        }}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          const from = opener.current;
          opener.current = null;
          if (event.defaultPrevented || !from?.isConnected) return;
          event.preventDefault();
          from.focus({ preventScroll: true });
        }}
        {...props}
      >
        <div
          className={cn(
            "flex items-center gap-2",
            showTitle ? "h-11 justify-between" : "h-10 justify-end",
          )}
        >
          <DialogTitle className={showTitle ? "min-w-0 truncate" : "sr-only"}>
            {title}
          </DialogTitle>
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={closeLabel}
            >
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        </div>
        {children}
      </Content>
    </DialogPortal>
  );
}
