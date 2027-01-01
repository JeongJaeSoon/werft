import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ChevronLeft, X } from "lucide-react";
import {
  type ComponentProps,
  createContext,
  type JSX,
  type ReactNode,
  type Ref,
  useContext,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { cn } from "../foundations/cn.ts";
import { OwnPlaces } from "../foundations/phone-places.tsx";
import { useMergedRef, usePhoneWindow } from "../foundations/phone-window.ts";
import { Button, holdRepeats } from "./button.tsx";

/*
 * shadcn/ui new-york Dialog — with sheet.tsx, the only place packages/ui
 * imports the Radix dialog. Changed from upstream: no built-in close (X)
 * button, since every dialog here states its own way out, and no
 * tw-animate-css classes; motion
 * comes from the caller's styles, which also own reduced-motion. The overlay
 * reads the overlay token instead of `bg-black/50`: colours live in tokens.css.
 * 480px wide, 16px padding, a 14px title: one width for form and confirm
 * dialogs, unless a dialog passes its own. On a phone none of that holds: a
 * dialog rises from the bottom, or with `phone="page"` covers the screen
 * (foundations/phone-window.ts).
 */

/** Closes the window around it, as its own close button would. */
export const CloseWindowContext = createContext<() => void>(() => {});

export function Dialog({
  open,
  defaultOpen = false,
  onOpenChange,
  ...props
}: ComponentProps<typeof DialogPrimitive.Root>): JSX.Element {
  // Held here rather than by Radix, whose own state has no way in for the
  // phone's Back.
  const [own, setOwn] = useState(defaultOpen);
  const change = (next: boolean) => {
    if (open === undefined) setOwn(next);
    onOpenChange?.(next);
  };
  return (
    <CloseWindowContext.Provider value={() => change(false)}>
      <DialogPrimitive.Root
        data-slot="dialog"
        open={open ?? own}
        onOpenChange={change}
        {...props}
      />
    </CloseWindowContext.Provider>
  );
}

export function DialogTrigger(
  props: ComponentProps<typeof DialogPrimitive.Trigger>,
): JSX.Element {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

export function DialogPortal({
  children,
  ...props
}: ComponentProps<typeof DialogPrimitive.Portal>): JSX.Element {
  return (
    <DialogPrimitive.Portal data-slot="dialog-portal" {...props}>
      <OwnPlaces>{children}</OwnPlaces>
    </DialogPrimitive.Portal>
  );
}

export function DialogClose(
  props: ComponentProps<typeof DialogPrimitive.Close>,
): JSX.Element {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

export function DialogOverlay({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Overlay>): JSX.Element {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn("fixed inset-0 z-50 bg-(--werft-color-overlay)", className)}
      {...props}
    />
  );
}

/**
 * A title beside a phone page's way back: two lines of a long one. The room
 * around it is outside it: a third line would show in its padding.
 */
export const PAGE_TITLE_CLASS =
  "mx-0 my-2 min-w-0 line-clamp-2 wrap-anywhere text-part leading-6";

/** Where the window around it has its title drawn: beside a phone page's way back. */
const TitlePlaceContext = createContext<HTMLElement | null>(null);

/** The line at the top of a phone's page window: the way back, then its name. */
export function WindowBack({
  label,
  children,
  ref,
}: {
  /** The button's name, in the screen's language: "뒤로". */
  readonly label: string;
  readonly children?: ReactNode;
  readonly ref?: Ref<HTMLDivElement> | undefined;
}): JSX.Element {
  return (
    <div ref={ref} data-slot="window-back" className="md:hidden">
      <DialogClose asChild>
        <Button type="button" variant="ghost" size="icon" aria-label={label}>
          <ChevronLeft aria-hidden="true" className="size-5" />
        </Button>
      </DialogClose>
      {children}
    </div>
  );
}

export type DialogContentProps = ComponentProps<
  typeof DialogPrimitive.Content
> & {
  readonly overlayClassName?: string | undefined;
  /** A search, whose field keeps the focus as it opens on a phone. */
  readonly keepFocus?: boolean | undefined;
} & (
    | {
        readonly phone?: "sheet" | undefined;
        readonly backLabel?: undefined;
        /** Draws a × on a phone, under this name: for contents with no cancel button. */
        readonly closeLabel?: string | undefined;
      }
    // For what is only looked at; give it an address, which Back leaves.
    | {
        readonly phone: "page";
        readonly backLabel: string;
        readonly closeLabel?: undefined;
      }
  );

export function DialogContent({
  className,
  overlayClassName,
  keepFocus,
  phone = "sheet",
  backLabel,
  closeLabel,
  ref,
  children,
  onOpenAutoFocus,
  onInteractOutside,
  ...props
}: DialogContentProps): JSX.Element {
  const close = useContext(CloseWindowContext);
  const [titlePlace, setTitlePlace] = useState<HTMLElement | null>(null);
  const onPhone = usePhoneWindow({ kind: phone, close, keepFocus });
  const mergedRef = useMergedRef(onPhone.ref, ref);
  return (
    <DialogPortal>
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          "fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] gap-4 -translate-x-1/2 -translate-y-1/2 max-md:translate-none rounded-card bg-popover p-4 shadow-pop sm:max-w-[30rem]",
          className,
        )}
        {...onPhone.props}
        {...props}
        ref={mergedRef}
        onOpenAutoFocus={(event) => {
          onOpenAutoFocus?.(event);
          onPhone.onOpenFocus(event);
        }}
        onInteractOutside={(event) => {
          onInteractOutside?.(event);
          if (onPhone.holds()) event.preventDefault();
        }}
      >
        {onPhone.phone && backLabel !== undefined ? (
          <WindowBack label={backLabel} ref={setTitlePlace} />
        ) : null}
        <TitlePlaceContext.Provider value={titlePlace}>
          {children}
        </TitlePlaceContext.Provider>
        {onPhone.phone && closeLabel !== undefined ? (
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-slot="window-close"
              aria-label={closeLabel}
            >
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        ) : null}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

export function DialogHeader({
  className,
  ...props
}: ComponentProps<"div">): JSX.Element {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-left empty:hidden", className)}
      {...props}
    />
  );
}

export function DialogFooter({
  className,
  closeOnly,
  ...props
}: ComponentProps<"div"> & {
  /** Holds a close button alone, which a phone's page has at its top. */
  readonly closeOnly?: boolean | undefined;
}): JSX.Element {
  return (
    <div
      data-slot="dialog-footer"
      data-close-only={closeOnly || undefined}
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className,
      )}
      {...holdRepeats}
      {...props}
    />
  );
}

export function DialogTitle({
  className,
  inPlace = false,
  ...props
}: ComponentProps<typeof DialogPrimitive.Title> & {
  /** For a window that lays out the line of the way back itself. */
  readonly inPlace?: boolean | undefined;
}): JSX.Element {
  const place = useContext(TitlePlaceContext);
  const besideBack = place !== null && !inPlace;
  const title = (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "text-balance font-semibold text-control leading-5",
        besideBack && PAGE_TITLE_CLASS,
        className,
      )}
      {...props}
    />
  );
  return besideBack ? createPortal(title, place) : title;
}

export function DialogDescription({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Description>): JSX.Element {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-pretty text-description text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}
