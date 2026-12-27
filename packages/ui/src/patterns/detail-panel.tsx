import type { ComponentProps, JSX, ReactNode } from "react";
import { createContext, useContext, useEffect, useRef, useState } from "react";

import { cn } from "../foundations/cn.ts";
import { useMediaQuery } from "../foundations/use-media-query.ts";
import { Sheet, SheetContent, SheetTrigger } from "../primitives/sheet.tsx";

/*
 * A list or a conversation with a detail panel on its right. Where there is
 * room the panel is a column that is always open, with no button to fold it:
 * beside a conversation from a 1024px screen, beside a list once the layout
 * itself is 1120px wide (the sidebar and margins take the rest of a narrower
 * screen). Below that the same contents open as a sheet: a list opens it from
 * a picked row, a conversation from one button. CSS decides what shows, so
 * the markup is the same at every width; the script only follows it to know
 * whether a sheet may open.
 */

/** The screens where a conversation's panel is a column beside it, for a part that places itself by it. */
export const DETAIL_PANEL_BESIDE = "(min-width: 64rem)";
const WIDE_SCREEN = DETAIL_PANEL_BESIDE;
const TABLET = "(min-width: 48rem)";
/** The container query `@min-[70rem]` below, in rems: its pixels follow the root font size. */
const LIST_COLUMN_REMS = 70;

type Beside = "list" | "chat";
/** Whether the panel column shows; null until the layout has been measured. */
type Column = boolean | null;

type RootState = {
  readonly open: boolean;
  readonly column: Column;
  readonly setColumn: (shown: Column) => void;
  /** Whether the sheet is the tablet's drawer, which the page stays usable beside. */
  readonly setDrawer: (drawer: boolean) => void;
};

const RootContext = createContext<RootState | null>(null);
const BesideContext = createContext<Beside>("list");

export type DetailLayoutProps = ComponentProps<"div"> & {
  /**
   * What the panel sits beside: a list gives it 420px; a conversation gives
   * it 28% of the layout, from 344px to 420px, so the conversation column
   * does not stretch thin on a wide frame.
   */
  readonly beside?: Beside | undefined;
  /**
   * The panel holds what is read and answered, and the list only picks it:
   * the panel takes the wider part, and a list with no room for one beside it
   * keeps its lines and their buttons near each other.
   */
  readonly reading?: boolean | undefined;
};

export function DetailLayout({
  beside = "list",
  reading = false,
  className,
  children,
  ...props
}: DetailLayoutProps): JSX.Element {
  const root = useContext(RootContext);
  const frame = useRef<HTMLDivElement>(null);
  const wideScreen = useMediaQuery(WIDE_SCREEN, false);
  const [wideFrame, setWideFrame] = useState<Column>(null);
  useEffect(() => {
    const element = frame.current;
    if (beside !== "list" || !element) return;
    if (typeof ResizeObserver === "undefined") {
      setWideFrame(false);
      return;
    }
    const observer = new ResizeObserver(([entry]) => {
      const rem = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );
      setWideFrame(
        (entry?.contentRect.width ?? 0) >= LIST_COLUMN_REMS * (rem || 16),
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [beside]);
  const column = beside === "chat" ? wideScreen : wideFrame;
  const setColumn = root?.setColumn;
  useEffect(() => {
    setColumn?.(column);
  }, [column, setColumn]);
  return (
    <BesideContext.Provider value={beside}>
      <div
        ref={frame}
        data-slot="detail-layout"
        data-beside={beside}
        className={cn("@container", className)}
        {...props}
      >
        <div
          className={cn(
            "grid grid-cols-[minmax(0,1fr)] items-start gap-6",
            beside === "chat"
              ? // Lines stay short enough to read however wide the window is.
                "justify-between lg:grid-cols-[minmax(0,60rem)_var(--werft-layout-chat-panel-width)]"
              : // A picked row's ground hangs into the gap: 24px are left beside it.
                "@min-[70rem]:gap-x-9",
            beside === "list" &&
              (reading
                ? "grid-cols-[minmax(0,47.5rem)] @min-[70rem]:grid-cols-[minmax(0,5fr)_minmax(0,8fr)]"
                : "@min-[70rem]:grid-cols-[minmax(0,1fr)_var(--werft-layout-detail-panel-width)]"),
          )}
        >
          {children}
        </div>
      </div>
    </BesideContext.Provider>
  );
}

export type DetailPanelRootProps = {
  /**
   * Whether the sheet is asked for. Leave out to let the trigger own it. A
   * list keeps its picked row apart from this: the sheet answers `false`
   * whenever the column shows instead, and the row stays picked.
   */
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  /** The trigger, the layout with its panel, and anything between them. */
  readonly children: ReactNode;
};

/** Holds the sheet, so a conversation's trigger can sit apart from the panel (in the page header). */
export function DetailPanelRoot({
  open: openProp,
  onOpenChange,
  children,
}: DetailPanelRootProps): JSX.Element {
  const [column, setColumn] = useState<Column>(null);
  const [drawer, setDrawer] = useState(false);
  const [own, setOwn] = useState(false);
  const asked = openProp ?? own;
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setOwn(next);
    onOpenChange?.(next);
  };
  // A sheet only where the column is known to be gone, so a first paint
  // before the layout is measured does not flash one.
  const open = asked && column === false;
  // Asked while the column shows (a row picked there, or widened with the
  // sheet up): the column holds it, and the ask is dropped so that narrowing
  // later does not pull a sheet over the page.
  useEffect(() => {
    if (column === true && asked) setOpen(false);
  });
  return (
    <RootContext.Provider value={{ open, column, setColumn, setDrawer }}>
      <Sheet open={open} onOpenChange={setOpen} modal={!drawer}>
        {children}
      </Sheet>
    </RootContext.Provider>
  );
}

/**
 * Whether the panel shows as a column, for a part under the root that marks
 * what the column holds: false until the layout is measured.
 */
export function useDetailPanelColumn(): boolean {
  const root = useContext(RootContext);
  if (!root) {
    throw new Error("useDetailPanelColumn needs a DetailPanelRoot around it");
  }
  return root.column === true;
}

/**
 * The one button that opens a conversation's panel as a sheet; hidden from
 * 1024px, where the panel is always open. A list has none: its rows open it.
 * It names no popup: on a tablet it toggles a region, not a dialog, and its
 * markup must not change with the width.
 */
export function DetailPanelTrigger({
  className,
  ...props
}: ComponentProps<typeof SheetTrigger>): JSX.Element {
  return (
    <SheetTrigger
      className={cn("lg:hidden", className)}
      aria-haspopup="false"
      {...props}
    />
  );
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
  const root = useContext(RootContext);
  if (!root) throw new Error("DetailPanel needs a DetailPanelRoot around it");
  const beside = useContext(BesideContext);
  const tablet = useMediaQuery(TABLET, false);
  const chat = beside === "chat";
  const drawer = chat && tablet;
  const setDrawer = root.setDrawer;
  useEffect(() => {
    setDrawer(drawer);
  }, [drawer, setDrawer]);
  return (
    <>
      {/* One copy of the contents at a time, so what is typed in them is not
          split in two. Moving between column and sheet mounts them again: a
          screen keeps what must survive that (the panel's picked tab) itself. */}
      <aside
        data-slot="detail-panel"
        aria-label={label}
        className={cn(
          "sticky top-4 hidden max-h-[calc(100vh-2rem)] overflow-y-auto rounded-card bg-card px-4 pb-4 shadow-card",
          chat ? "pt-1 lg:block" : "pt-4 @min-[70rem]:block",
          className,
        )}
        {...props}
      >
        {root.open ? null : children}
      </aside>
      {/* A conversation's panel brings its own tabs, so its sheet heads with the close button alone. */}
      <SheetContent
        title={label}
        closeLabel={closeLabel}
        side={drawer ? "right" : "bottom"}
        phone="page"
        showTitle={!chat}
      >
        {children}
      </SheetContent>
    </>
  );
}
