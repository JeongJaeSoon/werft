import { Content } from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ComponentProps, JSX } from "react";
import { Fragment, useContext, useRef } from "react";

import { cn } from "../foundations/cn.ts";
import {
  type PhoneWindow,
  useMergedRef,
  usePhoneWindow,
} from "../foundations/phone-window.ts";
import { Button } from "./button.tsx";
import {
  CloseWindowContext,
  Dialog,
  DialogClose,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  PAGE_TITLE_CLASS,
  WindowBack,
} from "./dialog.tsx";

/*
 * A sheet for narrow screens. From the bottom edge it is the console's phone
 * sheet: a modal dialog with its focus trap, Escape and scroll lock. From the
 * right it is the tablet's 344px side drawer, which the page stays usable
 * beside: pair it with `<Sheet modal={false}>`. It is a named region, not a
 * dialog; a click or focus outside and Escape leave it open, and only its
 * close button or its trigger closes it, unless a screen closes it in
 * `onEscapeKeyDown`. On a phone it is a window like any other
 * (foundations/phone-window.ts): `phone="page"` for what is looked at.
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
   * A right one that lies over a dimmed page instead of beside it: a dialog
   * that Escape and a press outside close. Leave `Sheet` modal with it.
   */
  readonly over?: boolean | undefined;
  /**
   * On a phone: `sheet` rises from the bottom, for something done; `page`
   * covers the screen, for something looked at. Give a page an address.
   */
  readonly phone?: PhoneWindow | undefined;
  /** Off where the contents hold a cancel button: one place closes a window. */
  readonly closeButton?: boolean | undefined;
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
  over = false,
  phone = "sheet",
  closeButton = true,
  showTitle = true,
  className,
  ref,
  children,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onEscapeKeyDown,
  onInteractOutside,
  onKeyDown,
  ...props
}: SheetContentProps): JSX.Element {
  /*
   * Radix gives focus back to its Trigger. A sheet a screen opens itself (a
   * picked row on a phone) has none, so focus would fall to <body>; what held
   * focus when the sheet opened gets it back instead.
   */
  const opener = useRef<HTMLElement | null>(null);
  const close = useContext(CloseWindowContext);
  const onPhone = usePhoneWindow({ kind: phone, close });
  const mergedRef = useMergedRef(onPhone.ref, ref);
  const right = side === "right" && !onPhone.phone;
  const drawer = right && !over;
  const page = phone === "page" && onPhone.phone;
  // A tool's name goes on after a "_", not one letter from its end.
  const name = title.split(/(?<=_)(?=[^_])/).map((part, at) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one title, never reordered
    <Fragment key={at}>
      {at > 0 ? <wbr /> : null}
      {part}
    </Fragment>
  ));
  return (
    <DialogPortal>
      {/* Radix draws no overlay for a non-modal dialog, so only the phone sheet dims the page. */}
      <DialogOverlay />
      <Content
        data-slot="sheet"
        data-side={side}
        role={drawer ? "complementary" : "dialog"}
        aria-modal={drawer ? undefined : "true"}
        aria-describedby={undefined}
        className={cn(
          "fixed z-50 overflow-y-auto bg-popover px-4 text-foreground outline-none",
          right
            ? "inset-y-0 right-0 w-[21.5rem] pb-4 shadow-drawer"
            : "inset-x-0 bottom-0 max-h-[80vh] rounded-t-(--werft-radius-sheet) pb-6",
          page ? "pt-0" : showTitle ? "pt-2" : "pt-1",
          className,
        )}
        {...onPhone.props}
        onEscapeKeyDown={(event) => {
          onEscapeKeyDown?.(event);
          if (drawer) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          onInteractOutside?.(event);
          if (drawer || onPhone.holds()) event.preventDefault();
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          const from = opener.current;
          if (!drawer || event.key !== "Tab" || !from?.isConnected) return;
          // Radix loops Tab inside even a non-modal dialog. Past either end
          // of the drawer, focus goes back to what opened it, the next stop
          // before the page.
          const stops = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>("*"),
          ).filter(
            (element) =>
              element.tabIndex >= 0 &&
              !element.matches(":disabled") &&
              !element.closest("[hidden]") &&
              getComputedStyle(element).display !== "none",
          );
          const edge = event.shiftKey ? stops[0] : stops.at(-1);
          if (document.activeElement !== edge) return;
          event.preventDefault();
          from.focus();
        }}
        onOpenAutoFocus={(event) => {
          const active = document.activeElement;
          opener.current =
            active instanceof HTMLElement && active !== document.body
              ? active
              : null;
          onOpenAutoFocus?.(event);
          onPhone.onOpenFocus(event);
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
        ref={mergedRef}
      >
        {page ? (
          <WindowBack label={closeLabel}>
            <DialogTitle className={PAGE_TITLE_CLASS}>{name}</DialogTitle>
          </WindowBack>
        ) : (
          <div
            className={cn(
              "flex items-center gap-2",
              showTitle ? "min-h-11 justify-between" : "h-10 justify-end",
            )}
          >
            <DialogTitle
              className={
                showTitle ? "min-w-0 wrap-anywhere text-control" : "sr-only"
              }
            >
              {name}
            </DialogTitle>
            {closeButton ? (
              <DialogClose asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={closeLabel}
                >
                  <X aria-hidden="true" />
                </Button>
              </DialogClose>
            ) : null}
          </div>
        )}
        {children}
      </Content>
    </DialogPortal>
  );
}
