import type { ComponentProps, JSX, ReactNode } from "react";
import { createContext, useContext, useEffect, useRef, useState } from "react";

import { cn } from "../foundations/cn.ts";
import { useMediaQuery } from "../foundations/use-media-query.ts";
import { Sheet, SheetContent, SheetTrigger } from "../primitives/sheet.tsx";

/*
 * A list or a conversation with a detail panel on its right. From 1024px the
 * panel is a column that is always open, with no button to fold it. Below
 * that the column is gone and one button opens the same contents as a bottom
 * sheet. Which side shows is CSS alone, so the markup is the same at every
 * width.
 */

const WIDE = "(min-width: 64rem)";

type PanelState = { readonly open: boolean };

const PanelContext = createContext<PanelState | null>(null);

export type DetailLayoutProps = ComponentProps<"div"> & {
  /**
   * What the panel sits beside: a list gives it 420px; a conversation gives
   * it 28% of the layout, from 344px to 420px, so the conversation column
   * does not stretch thin on a wide frame.
   */
  readonly beside?: "list" | "chat" | undefined;
};

export function DetailLayout({
  beside = "list",
  className,
  ...props
}: DetailLayoutProps): JSX.Element {
  return (
    <div
      data-slot="detail-layout"
      data-beside={beside}
      className={cn(
        "grid grid-cols-[minmax(0,1fr)] items-start gap-6",
        beside === "chat"
          ? "lg:grid-cols-[minmax(0,1fr)_var(--werft-layout-chat-panel-width)]"
          : "lg:grid-cols-[minmax(0,1fr)_var(--werft-layout-detail-panel-width)]",
        className,
      )}
      {...props}
    />
  );
}

export type DetailPanelRootProps = {
  /** Whether the sheet is open on a narrow screen. Leave out to let the trigger own it. */
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  /** The trigger, the layout with its panel, and anything between them. */
  readonly children: ReactNode;
};

/** Holds the narrow screen's sheet, so the trigger can sit apart from the panel (in the page header). */
export function DetailPanelRoot({
  open: openProp,
  onOpenChange,
  children,
}: DetailPanelRootProps): JSX.Element {
  const wide = useMediaQuery(WIDE, false);
  const [own, setOwn] = useState(false);
  const asked = openProp ?? own;
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setOwn(next);
    onOpenChange?.(next);
  };
  // From 1024px there is no sheet: a row picked there only changes the column.
  const open = asked && !wide;
  // Widened with the sheet up: it closes, and narrowing again does not bring it back.
  const wasWide = useRef(wide);
  useEffect(() => {
    if (wide && !wasWide.current && asked) setOpen(false);
    wasWide.current = wide;
  });
  return (
    <PanelContext.Provider value={{ open }}>
      <Sheet open={open} onOpenChange={setOpen}>
        {children}
      </Sheet>
    </PanelContext.Provider>
  );
}

/** The one button that opens the panel as a sheet; hidden from 1024px, where the panel is always open. */
export function DetailPanelTrigger({
  className,
  ...props
}: ComponentProps<typeof SheetTrigger>): JSX.Element {
  return <SheetTrigger className={cn("lg:hidden", className)} {...props} />;
}

export type DetailPanelProps = Omit<ComponentProps<"aside">, "children"> & {
  /** Names the panel, and titles the sheet. */
  readonly label: string;
  /** The sheet's close button, in the screen's language. */
  readonly closeLabel: string;
  readonly children: ReactNode;
};

export function DetailPanel({
  label,
  closeLabel,
  className,
  children,
  ...props
}: DetailPanelProps): JSX.Element {
  const state = useContext(PanelContext);
  if (!state) throw new Error("DetailPanel needs a DetailPanelRoot around it");
  const { open } = state;
  return (
    <>
      {/* One copy of the contents at a time, so what is typed in them is not
          split in two. Moving between column and sheet mounts them again: a
          screen keeps what must survive that (the panel's picked tab) itself. */}
      <aside
        data-slot="detail-panel"
        aria-label={label}
        className={cn(
          "sticky top-4 hidden max-h-[calc(100vh-2rem)] overflow-y-auto rounded-card border px-4 pt-4 pb-4 in-data-[beside=chat]:pt-1 lg:block",
          className,
        )}
        {...props}
      >
        {open ? null : children}
      </aside>
      <SheetContent title={label} closeLabel={closeLabel}>
        {children}
      </SheetContent>
    </>
  );
}
