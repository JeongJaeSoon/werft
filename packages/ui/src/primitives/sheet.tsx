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
 * A sheet from the bottom edge, for narrow screens: the Radix dialog with
 * its focus trap, Escape and scroll lock, drawn as the console's phone
 * sheet (top corners 16px, up to 80% of the screen tall, a 44px head with
 * the title and a close button).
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
};

export function SheetContent({
  title,
  closeLabel,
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
      <DialogOverlay />
      <Content
        data-slot="sheet"
        aria-modal="true"
        aria-describedby={undefined}
        className={cn(
          "fixed inset-x-0 bottom-0 z-50 max-h-[80vh] overflow-y-auto rounded-t-(--werft-radius-sheet) bg-background px-4 pt-2 pb-6 text-foreground shadow-pop outline-none",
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
        <div className="flex h-11 items-center justify-between gap-2">
          <DialogTitle className="min-w-0 truncate">{title}</DialogTitle>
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
