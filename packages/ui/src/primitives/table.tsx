import {
  type ComponentProps,
  type FocusEvent,
  Fragment,
  type JSX,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { cn } from "../foundations/cn.ts";

/*
 * The console's tables. One rule for all of them: a table fills its place,
 * each column at least as wide as what it holds. The room left over is shared
 * equally between the columns (gapShares), or, in a list with a long title, by
 * the ratios its headers declare. A cell never wraps: it ends in "…" and
 * carries its whole text, so every row is one line: 48px in a list, 40px in a
 * `framed` or `compact` table, 56px where a cell has two lines in either. A
 * line parts two rows; there is none under the last. The words of the first and last cells stand on
 * the page's own edges and a row's ground reaches --werft-table-padding-x past
 * them; neighbours sit --werft-table-cell-padding-x from each side. There is no
 * frame and no header ground, unless the container is `framed` (a card of its
 * own, inside a settings group). The lines between rows: styles.css.
 */

/*
 * A long-text column (ratio 2 or more) claims at most LONG_OWN of its text as
 * its own width, so one very long title cannot push the other columns out.
 * When the table is too narrow for what it holds, the long-text columns give
 * way first, down to LONG_FLOOR, then the other columns with a ratio, down to
 * COLUMN_FLOOR, and last those columns down to their heading. No column goes
 * under its heading's width: a cut cell carries its whole text, a heading does
 * not. Pixels, as measured.
 */
const LONG_OWN = 280;
const LONG_FLOOR = 160;
const COLUMN_FLOOR = 88;

/**
 * Each column's share of the room left over when no header declares a ratio:
 * one equal part for each gap between two columns, given to the column whose
 * words leave that side empty, so the gaps look alike. `atEnd` says which
 * columns sit at the end of their cell. Between such a column and words after
 * it neither side is empty, so that gap gets nothing.
 */
export function gapShares(atEnd: readonly boolean[]): number[] {
  const shares = atEnd.map(() => 0);
  for (let i = 0; i < atEnd.length - 1; i++) {
    if (atEnd[i + 1]) shares[i + 1] = (shares[i + 1] ?? 0) + 1;
    else if (!atEnd[i]) shares[i] = (shares[i] ?? 0) + 1;
  }
  // `every(share === 0)` would narrow the array to zeros.
  if (!shares.some((share) => share > 0)) shares[shares.length - 1] = 1;
  return shares;
}

/**
 * Column widths in px for a table `room` wide, from each column's measured
 * width (its widest cell), its ratio and the width its heading needs. With
 * `gaps` (gapShares) the room left over follows those instead, and the ratios
 * only say what gives way in a narrow table.
 */
export function fitColumnWidths(
  measured: readonly number[],
  ratios: readonly number[],
  room: number,
  headings: readonly number[] = [],
  gaps?: readonly number[],
): number[] {
  const own = measured.map((w, i) =>
    !gaps && (ratios[i] ?? 0) >= 2 ? Math.min(w, LONG_OWN) : w,
  );
  const sum = own.reduce((a, b) => a + b, 0);
  if (sum <= room) {
    const shares = gaps ?? ratios;
    const total = shares.reduce((a, b) => a + b, 0);
    return own.map(
      (w, i) =>
        w + (room - sum) * (total ? (shares[i] ?? 0) / total : 1 / own.length),
    );
  }
  let need = sum - room;
  let widths = own;
  const giveWay = (pick: (i: number) => boolean, floor: number) => {
    const give = widths.map((w, i) =>
      pick(i) ? Math.max(0, w - Math.max(floor, headings[i] ?? 0)) : 0,
    );
    const can = give.reduce((a, b) => a + b, 0);
    if (!can || need <= 0) return;
    const take = Math.min(need, can);
    widths = widths.map((w, i) => w - take * ((give[i] ?? 0) / can));
    need -= take;
  };
  giveWay((i) => (ratios[i] ?? 0) >= 2, LONG_FLOOR);
  giveWay((i) => (ratios[i] ?? 0) > 0, COLUMN_FLOOR);
  giveWay((i) => (ratios[i] ?? 0) > 0, 0);
  return widths;
}

/**
 * What each column needs to say something: its words, or the floor of its kind
 * when that is less. The first column names the row, so its floor is the long
 * one. A stacked table with no room for these draws rows instead.
 */
export function leastColumnWidths(
  measured: readonly number[],
  ratios: readonly number[],
  headings: readonly number[],
): number[] {
  return measured.map((w, i) => {
    const ratio = ratios[i] ?? 0;
    if (ratio === 0) return w;
    const floor = i === 0 || ratio >= 2 ? LONG_FLOOR : COLUMN_FLOOR;
    return Math.min(w, Math.max(floor, headings[i] ?? 0));
  });
}

/** Columns of fixed-size things (numbers, buttons, a switch): at the end of their cell. */
const NO_SHARE = new Set(["numeric", "actions", "switch"]);

/**
 * A column's ratio: the header's `ratio`, else 3 for the first column and the
 * long-text one, nothing for a column without a heading or of fixed-size
 * things, 1 for the rest.
 */
export function columnRatio(column: {
  readonly index: number;
  readonly ratio?: number | undefined;
  readonly variant: string;
  readonly heading: string;
}): number {
  if (column.ratio !== undefined) return column.ratio;
  if (column.index === 0 || column.variant === "text") return 3;
  if (NO_SHARE.has(column.variant) || column.heading.trim() === "") return 0;
  return 1;
}

const FOCUSABLE = "a[href], button, input, select, textarea, [tabindex]";

/** The words a cut cell shows in full: no icons, avatars or hidden parts. */
function fullText(cell: HTMLElement, stacked: boolean): string {
  const copy = cell.cloneNode(true) as HTMLElement;
  const hide = stacked
    ? "[aria-hidden=true], .sr-only"
    : "[aria-hidden=true], .sr-only, [data-slot=table-summary]";
  for (const part of Array.from(copy.querySelectorAll(hide))) part.remove();
  // The summary is its own line; its words must not run into the title's.
  for (const line of Array.from(
    copy.querySelectorAll("[data-slot=table-summary]"),
  ))
    line.before(" ");
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}

/**
 * Marks the cells that end in "…": the whole text as the title (unless the
 * caller gave one), and a tab stop when nothing inside takes focus, so the
 * keyboard can reach it and show the text (Table's tip). A cell that fits
 * again loses what was added.
 */
export function markCutCells(table: HTMLTableElement, stacked: boolean): void {
  const cells: HTMLElement[] = Array.from(table.querySelectorAll("th, td"));
  for (const cell of cells) {
    const parts: Element[] = [cell, ...Array.from(cell.querySelectorAll("*"))];
    // A 1px box is screen-reader text (sr-only), which always "overflows".
    const cut = parts.some(
      (el) => el.clientWidth > 1 && el.scrollWidth > el.clientWidth + 1,
    );
    const ours = cell.hasAttribute("data-cut");
    if (cut && (ours || !cell.hasAttribute("title"))) {
      cell.setAttribute("data-cut", "");
      cell.title = fullText(cell, stacked);
      if (!cell.hasAttribute("tabindex") && !cell.querySelector(FOCUSABLE)) {
        cell.tabIndex = 0;
        cell.setAttribute("data-cut-stop", "");
      }
    } else if (!cut && ours) {
      cell.removeAttribute("data-cut");
      cell.removeAttribute("title");
      if (cell.hasAttribute("data-cut-stop")) {
        cell.removeAttribute("tabindex");
        cell.removeAttribute("data-cut-stop");
      }
    }
  }
}

function isFrom(width: "48rem" | "64rem"): boolean {
  return typeof window.matchMedia !== "function"
    ? true
    : window.matchMedia(`(min-width: ${width})`).matches;
}

/*
 * Writes the column widths into a <colgroup> of its own (React renders none),
 * measured with the table laid out by content. Under 1024px a stacked table
 * whose columns do not fit draws rows instead (`data-narrow`); under 768px any
 * other table is left to its content and scrolls.
 */
function fitTable(table: HTMLTableElement): void {
  table.querySelector(":scope > colgroup[data-fit]")?.remove();
  table.removeAttribute("data-fitted");
  table.removeAttribute("data-narrow");
  const stacks = table.hasAttribute("data-stack") && !isFrom("64rem");
  // A phone's list is rows, however few its columns.
  if (stacks && !isFrom("48rem")) {
    table.setAttribute("data-narrow", "");
    return;
  }
  // A column a screen hides at this width has no place in the colgroup.
  const heads = Array.from(
    table.querySelectorAll<HTMLElement>(":scope > thead > tr:first-child > th"),
  ).filter((th) => getComputedStyle(th).display !== "none");
  if (!isFrom("48rem") || heads.length === 0) return;
  const ratios = heads.map((th, index) =>
    columnRatio({
      index,
      ratio:
        th.dataset.ratio === undefined ? undefined : Number(th.dataset.ratio),
      variant: th.dataset.variant ?? "default",
      heading: th.textContent ?? "",
    }),
  );
  table.setAttribute("data-measuring", "");
  // Else a narrow place would press the columns before they are measured.
  if (stacks) table.style.width = "max-content";
  // 1px over: the share of the table each width becomes is cut to 1/64px, and a
  // column left that much under its words would wrap them.
  const measured = heads.map(
    (th) => Math.ceil(th.getBoundingClientRect().width) + 1,
  );
  const headings = heads.map((th) => Math.ceil(headingWidth(th)));
  // What stands beside a name keeps its width: the column is never less than
  // the widest of its cells once each name is at its own least.
  const names = Array.from(
    table.querySelectorAll<HTMLElement>("td:first-child [data-gives]"),
  );
  if (names.length > 0) {
    for (const name of names)
      name.style.maxWidth = getComputedStyle(name).minWidth;
    headings[0] = Math.ceil(heads[0]?.getBoundingClientRect().width ?? 0) + 1;
    for (const name of names) name.style.maxWidth = "";
  }
  table.removeAttribute("data-measuring");
  table.style.width = "";
  // Laid out by content, a table of uncut cells is wider than its place;
  // fixed, it is as wide as its place.
  table.setAttribute("data-fitted", "");
  const room = table.getBoundingClientRect().width;
  if (room <= 0) {
    table.removeAttribute("data-fitted");
    return;
  }
  const least = stacks
    ? leastColumnWidths(measured, ratios, headings)
    : headings;
  if (stacks && least.reduce((a, b) => a + b, 0) > room) {
    table.removeAttribute("data-fitted");
    table.setAttribute("data-narrow", "");
    return;
  }
  const gaps = heads.some((th) => th.dataset.ratio !== undefined)
    ? undefined
    : gapShares(heads.map((th) => NO_SHARE.has(th.dataset.variant ?? "")));
  const widths = fitColumnWidths(measured, ratios, room, least, gaps);
  const all = widths.reduce((a, b) => a + b, 0);
  const group = document.createElement("colgroup");
  group.setAttribute("data-fit", "");
  for (const w of widths) {
    const col = document.createElement("col");
    col.style.width = `${((w / all) * 100).toFixed(3)}%`;
    group.append(col);
  }
  table.prepend(group);
}

/** A header cell's words and its padding: the least it can be without "…". */
function headingWidth(th: HTMLElement): number {
  const words = document.createRange();
  words.selectNodeContents(th);
  const style = getComputedStyle(th);
  const px = (value: string) => Number.parseFloat(value) || 0;
  return (
    (words.getBoundingClientRect?.().width ?? 0) +
    px(style.paddingLeft) +
    px(style.paddingRight)
  );
}

/** Fits the table and marks its cut cells, again whenever its place, faces or content change. */
function useFitTable() {
  const ref = useRef<HTMLTableElement | null>(null);
  useLayoutEffect(() => {
    const table = ref.current;
    if (!table) return;
    let frame = 0;
    const content = new MutationObserver(() => soon());
    const fit = () => {
      // Measured, its rows are lower: the page would be too short for a moment
      // for where it is scrolled to, and be moved up.
      const place = table.parentElement;
      const held = place?.style.minHeight ?? "";
      if (place) place.style.minHeight = `${place.offsetHeight}px`;
      fitTable(table);
      if (place) place.style.minHeight = held;
      markCutCells(table, table.hasAttribute("data-narrow"));
      // Our own colgroup and marks are not a content change.
      content.takeRecords();
    };
    const soon = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        fit();
      });
    };
    fit();
    content.observe(table, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    const place =
      typeof ResizeObserver === "function" ? new ResizeObserver(soon) : null;
    if (table.parentElement) place?.observe(table.parentElement);
    document.fonts?.addEventListener?.("loadingdone", soon);
    return () => {
      cancelAnimationFrame(frame);
      content.disconnect();
      place?.disconnect();
      document.fonts?.removeEventListener?.("loadingdone", soon);
    };
  }, []);
  return ref;
}

/* 40px rows and a 36px heading, where a pointer presses them and not a finger. */
const COMPACT =
  "lg:[--werft-row-min-height:--spacing(10)] lg:[--werft-row-head-min-height:--spacing(9)]";

export type TableContainerProps = ComponentProps<"section"> & {
  readonly label: string;
  /**
   * A table under a heading of its own (in a settings group, a chat message)
   * is a card: the card's edge, words 16px in. The list a page is about has
   * no heading and no card.
   */
  readonly framed?: boolean | undefined;
};

/**
 * The place a table sits in. It scrolls sideways when the table is wider than
 * the screen; the tab stop lets a keyboard reach it and scroll with the arrow
 * keys. Its focus ring is the console's (apps/web styles.css), drawn here too
 * so a host without that rule still shows where focus is.
 */
export function TableContainer({
  label,
  framed = false,
  className,
  onMouseDown,
  ...props
}: TableContainerProps): JSX.Element {
  return (
    <section
      data-slot="table-container"
      data-framed={framed || undefined}
      aria-label={label}
      // relative: an sr-only header cell scrolled out of view would
      // otherwise widen the page instead of the scroller.
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll container must be focusable to scroll by keyboard
      tabIndex={0}
      // The stop is the keyboard's: a press beside the controls would focus the
      // whole table. Stopping the press itself would stop selecting text too.
      onMouseDown={(event) => {
        onMouseDown?.(event);
        const place = event.currentTarget;
        place.removeAttribute("tabindex");
        setTimeout(() => {
          place.tabIndex = 0;
        });
      }}
      className={cn(
        "group/frame relative overflow-x-auto focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2",
        framed
          ? ["rounded-card bg-card shadow-card", COMPACT]
          : // On a phone, room for a control's hairline at the scroller's edge.
            // Rows drawn on a tablet stand there too.
            "max-md:-mx-1 max-md:px-1 md:-mx-(--werft-table-padding-x) md:has-[>[data-narrow]]:-mx-1 md:has-[>[data-narrow]]:px-1",
        className,
      )}
      {...props}
    />
  );
}

export type TableProps = ComponentProps<"table"> & {
  /**
   * On a phone or a tablet whose width does not hold the columns, each row
   * becomes its first cell's line and the summary under it (TableCell
   * `summary`); the other cells hide but `keepOnPhone` ones. A table that fits
   * stays a table. Style such a row with the `as-rows:` variant, not by the
   * screen's width. Off, the table keeps its columns and scrolls sideways.
   */
  readonly stackOnPhone?: boolean | undefined;
  /**
   * 40px rows, for a small table that is only read, or one inside a card or a
   * panel. A `framed` container's table has them already.
   */
  readonly compact?: boolean | undefined;
};

interface Tip {
  readonly text: string;
  readonly cell: HTMLElement;
}

export function Table({
  stackOnPhone = false,
  compact = false,
  className,
  ref,
  onFocus,
  onBlur,
  ...props
}: TableProps): JSX.Element {
  const own = useFitTable();
  const setRef = useCallback(
    (node: HTMLTableElement | null) => {
      own.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref)
        (ref as { current: HTMLTableElement | null }).current = node;
    },
    [own, ref],
  );
  const [tip, setTip] = useState<Tip | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!tip) return;
    // Under its cell, kept inside the window: its width is known only once
    // drawn. It follows the cell when anything scrolls, for focus itself
    // scrolls a cell below the fold into view.
    const place = () => {
      const drawn = tipRef.current;
      if (!drawn) return;
      const box = tip.cell.getBoundingClientRect();
      const room = window.innerWidth - drawn.offsetWidth - 8;
      drawn.style.left = `${Math.max(8, Math.min(box.left, room))}px`;
      drawn.style.top = `${box.bottom + 4}px`;
    };
    // Escape hides it without moving focus (WCAG 1.4.13).
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTip(null);
    };
    place();
    window.addEventListener("scroll", place, { capture: true, passive: true });
    window.addEventListener("keydown", dismiss);
    return () => {
      window.removeEventListener("scroll", place, { capture: true });
      window.removeEventListener("keydown", dismiss);
    };
  }, [tip]);
  // The mouse reads a cut cell's title; the keyboard gets the same words here.
  const showTip = (event: FocusEvent<HTMLTableElement>) => {
    onFocus?.(event);
    // Focus lands on a link or button inside a cut cell, not on the cell.
    const target = event.target as HTMLElement;
    const cell = target.closest<HTMLElement>("[data-cut]");
    if (!cell || !target.matches(":focus-visible")) return;
    setTip({ text: cell.title, cell });
  };
  const hideTip = (event: FocusEvent<HTMLTableElement>) => {
    onBlur?.(event);
    setTip(null);
  };
  return (
    <>
      <table
        ref={setRef}
        data-slot="table"
        data-stack={stackOnPhone || undefined}
        onFocus={showTip}
        onBlur={hideTip}
        className={cn(
          "group/table w-full border-separate border-spacing-0 text-control data-[fitted]:table-fixed data-[measuring]:table-auto data-[measuring]:w-auto",
          "data-[narrow]:block",
          compact && COMPACT,
          className,
        )}
        {...props}
      />
      {tip ? (
        <div
          ref={tipRef}
          role="tooltip"
          data-slot="table-tip"
          className="pointer-events-none fixed z-50 max-w-[min(35rem,calc(100vw-2rem))] break-words rounded-control bg-popover px-3 py-1.5 text-control text-popover-foreground leading-[var(--werft-leading-bubble)] shadow-pop"
        >
          {tip.text}
        </div>
      ) : null}
    </>
  );
}

export function TableHeader({
  className,
  ...props
}: ComponentProps<"thead">): JSX.Element {
  return (
    <thead
      data-slot="table-header"
      className={cn("as-rows:hidden", className)}
      {...props}
    />
  );
}

export function TableBody({
  className,
  ...props
}: ComponentProps<"tbody">): JSX.Element {
  return (
    <tbody
      data-slot="table-body"
      className={cn(
        // The motion token is 0ms under reduced motion.
        // A cell as wide as the table holds what a row opened, which is no row
        // to press. `:where` keeps a picked row's ground the stronger one.
        "as-rows:block md:group-not-data-[narrow]/table:[&>tr:hover>td:not(:where([colspan]:only-child))]:bg-surface-sunken [&>tr>td]:transition-colors [&>tr>td]:duration-[var(--werft-motion-normal)]",
        className,
      )}
      {...props}
    />
  );
}

/**
 * The sum line under a list: the count in the first cell, each sum
 * (TableSum) under its own column. Cost, when summed, is the last column.
 */
export function TableFooter({
  className,
  ...props
}: ComponentProps<"tfoot">): JSX.Element {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        "text-caption text-subtle-foreground [&>tr>td]:h-[var(--werft-row-head-min-height)] [&>tr>td]:border-b-0 as-rows:block as-rows:[&>tr]:border-b-0 as-rows:[&>tr]:pt-2 as-rows:[&>tr]:pb-0",
        className,
      )}
      {...props}
    />
  );
}

export type TableSumProps = ComponentProps<"span"> & {
  /**
   * What is summed, e.g. "비용 합계". Wide, it heads the cell before the
   * sum's column; a stacked phone row has no columns, so it shows here.
   */
  readonly label?: ReactNode;
};

export function TableSum({
  label,
  className,
  children,
  ...props
}: TableSumProps): JSX.Element {
  return (
    <>
      {label === undefined ? null : (
        <span className="sr-only as-rows:not-sr-only">{label} </span>
      )}
      <span
        data-slot="table-sum"
        className={cn(
          "font-medium text-control text-foreground tabular-nums",
          className,
        )}
        {...props}
      >
        {children}
      </span>
    </>
  );
}

export type TableRowProps = ComponentProps<"tr"> & {
  /**
   * Draws the row in the inactive tone (styles.css): faint text, badges
   * without hue, buttons untouched. Say "inactive" in the row's text too.
   */
  readonly inactive?: boolean | undefined;
  /**
   * The row whose detail is open beside the table: a pale blue ground. Drawn only where DetailLayout shows its panel as a column (its
   * container is 70rem wide): below that the detail is a sheet that hides what
   * it was opened from, so no row is marked.
   */
  readonly selected?: boolean | undefined;
};

export function TableRow({
  inactive = false,
  selected = false,
  className,
  ...props
}: TableRowProps): JSX.Element {
  return (
    <tr
      data-slot="table-row"
      data-inactive={inactive || undefined}
      data-selected={selected || undefined}
      className={cn(
        "as-rows:flex as-rows:min-h-(--werft-phone-row-one) as-rows:items-center as-rows:gap-3 as-rows:border-b as-rows:py-2 as-rows:has-[[data-slot=table-summary]]:min-h-(--werft-phone-row-two) as-rows:[tbody:last-child>&:last-child]:border-b-0",
        // The row's, not its last cell's: that one may be hidden there.
        "as-rows:group-data-[framed]/frame:pr-[var(--werft-space-4)]",
        // The second class keeps the ground under the pointer: without the
        // attribute in it, the body's hover rule would win.
        selected &&
          "@min-[70rem]:[&>td]:bg-picked @min-[70rem]:data-[selected]:[&:hover>td]:bg-picked",
        className,
      )}
      {...props}
    />
  );
}

/*
 * `actions` is a column of row buttons: as narrow as its content and every
 * labelled button in it at least --werft-row-action-button-min-width wide,
 * RowAction's floor; an icon button keeps its own square size. `nowrap` is a
 * date or badge column. `numeric` is a number compared down the column
 * (count, cost, tokens, time, ratio): tabular figures, header and cells at the
 * end. `switch` is the last column, a switch under a visible header naming
 * the setting: both end at one x. `text` is the long-text column, ratio 3 like
 * the first. Give a column's header and its cells the same variant.
 *
 * While the table is measured its columns take their content's width, so a
 * `text` column drops the floor and ceiling that hold it before it is fitted.
 * Once fitted it drops its full width too, which would squeeze the others.
 */
const CELL_VARIANT = {
  default: "",
  actions:
    "text-right [&_[data-slot=button]:not([data-size^=icon])]:min-w-[var(--werft-row-action-button-min-width)]",
  nowrap: "",
  numeric: "text-right tabular-nums",
  switch: "text-right [&>[data-slot=switch]]:ml-auto",
  text: "w-full group-data-[fitted]/table:w-auto min-w-[var(--werft-row-text-min-width)] max-w-0 group-data-[measuring]/table:w-auto group-data-[measuring]/table:min-w-0 group-data-[measuring]/table:max-w-none [&_[data-slot=row-lines]>*:not(:first-child)]:truncate",
} as const;

export type TableCellVariant = keyof typeof CELL_VARIANT;

const CELL =
  "overflow-hidden text-ellipsis whitespace-nowrap border-b px-[var(--werft-table-cell-padding-x)] py-0 align-middle first:pl-[var(--werft-table-padding-x)] last:pr-[var(--werft-table-padding-x)] group-data-[framed]/frame:first:pl-[var(--werft-space-4)] group-data-[framed]/frame:last:pr-[var(--werft-space-4)] data-[cut-stop]:focus-visible:outline-2 data-[cut-stop]:focus-visible:outline-focus-ring data-[cut-stop]:focus-visible:-outline-offset-2";

export type TableHeadProps = ComponentProps<"th"> & {
  readonly variant?: TableCellVariant;
  /**
   * The column's share of the room left over, against the other columns'.
   * Unset: 3 for the first and a `text` column, 0 for a column without a
   * heading or of numbers, buttons or a switch, 1 for the rest.
   */
  readonly ratio?: number | undefined;
};

export function TableHead({
  variant = "default",
  ratio,
  className,
  ...props
}: TableHeadProps): JSX.Element {
  return (
    <th
      data-slot="table-head"
      data-variant={variant}
      data-ratio={ratio}
      className={cn(
        CELL,
        "h-[var(--werft-row-head-min-height)] text-left font-medium text-caption text-muted-foreground leading-5",
        CELL_VARIANT[variant],
        className,
      )}
      {...props}
    />
  );
}

export type TableCellProps = ComponentProps<"td"> & {
  readonly variant?: TableCellVariant;
  /**
   * In a stacked table drawn as rows, the one line under the first cell that
   * stands for the hidden cells, e.g. status · time · cost. Give it to the
   * first cell only; it ends in "…" when long.
   */
  readonly summary?: ReactNode;
  /**
   * A face before the cell's words: 24px beside them, and 32px beside both
   * the words and the summary in a stacked table drawn as rows.
   */
  readonly lead?: ReactNode;
  /** The face is for the rows alone: the table has a column with it. */
  readonly leadOnPhone?: boolean | undefined;
  /** In a stacked table drawn as rows, stays beside the first cell (a switch, a button, a sum). */
  readonly keepOnPhone?: boolean | undefined;
  /** The same on a tablet alone, whose rows have the room. */
  readonly keepOnTablet?: boolean | undefined;
};

export function TableCell({
  variant = "default",
  summary,
  lead,
  leadOnPhone = false,
  keepOnPhone = false,
  keepOnTablet = false,
  className,
  children,
  ...props
}: TableCellProps): JSX.Element {
  const words = (
    <>
      {children}
      {summary === undefined ? null : (
        <div
          data-slot="table-summary"
          // Cut sideways only: a small button's 44px reaches out up and down.
          className="mt-0.5 hidden truncate overflow-x-clip overflow-y-visible font-normal text-description text-subtle-foreground leading-5 as-rows:block"
        >
          {summary}
        </div>
      )}
    </>
  );
  return (
    <td
      data-slot="table-cell"
      data-variant={variant}
      data-keep={keepOnPhone || undefined}
      className={cn(
        CELL,
        // No line under the last row, unless the sums stand below it. A cell of
        // two lines is 56px.
        "h-[var(--werft-row-min-height)] text-left leading-5 [tbody:last-child>tr:last-child>&]:border-b-0 group-data-[framed]/frame:[tr:last-child>&]:border-b-0 md:[&.whitespace-normal]:py-[7.5px] md:has-[[data-slot=row-lines]]:h-14 md:has-[[data-slot=row-lines]]:py-[7.5px] md:[--werft-row-line-gap:0px] [&_[data-slot=row-lines]>*]:leading-5",
        CELL_VARIANT[variant],
        "as-rows:hidden as-rows:h-auto as-rows:border-0 as-rows:p-0 as-rows:group-data-[framed]/frame:last:pr-0",
        "as-rows:first:block as-rows:first:min-w-0 as-rows:first:max-w-none as-rows:first:flex-1",
        // On the baseline a button would leave the room of a letter's tail under it.
        keepOnPhone &&
          "as-rows:block as-rows:flex-none as-rows:overflow-visible as-rows:*:align-middle",
        keepOnTablet && "md:as-rows:block md:as-rows:flex-none",
        className,
      )}
      {...props}
    >
      {lead === undefined ? (
        words
      ) : (
        <div
          className={cn(
            "flex min-w-0 items-center gap-2 as-rows:gap-3",
            leadOnPhone && "gap-0",
          )}
        >
          <span
            className={cn(
              "flex flex-none as-rows:*:size-8 as-rows:*:text-caption",
              leadOnPhone && "hidden as-rows:flex",
            )}
          >
            {lead}
          </span>
          <div className="min-w-0 flex-1 truncate overflow-x-clip overflow-y-visible">
            {words}
          </div>
        </div>
      )}
    </td>
  );
}

/**
 * A stacked row's facts on one line, a dot between two, so every row of a list
 * is as tall as the next: what does not fit is cut from the end, so what must
 * be read comes first. Empty ones are left out. `oneLine={false}` is for facts
 * that stand alone, not in a list.
 */
export function TableFacts({
  facts,
  oneLine = true,
}: {
  readonly facts: readonly ReactNode[];
  readonly oneLine?: boolean;
}): JSX.Element {
  const shown = facts.filter(
    (fact) => fact !== null && fact !== undefined && fact !== "",
  );
  if (oneLine)
    return (
      // A state's dot and words, set on the baseline, would add a pixel.
      <span className="block truncate *:align-top">
        {shown.map((fact, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a row's facts keep their order
          <Fragment key={at}>
            {at === 0 ? null : <span aria-hidden="true">{" · "}</span>}
            {fact}
          </Fragment>
        ))}
      </span>
    );
  return (
    // The first fact of each line has its dot in the margin, which is clipped.
    <span className="block overflow-x-clip">
      <span className="-ml-4 flex flex-wrap">
        {shown.map((fact, at) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: a row's facts keep their order
            key={at}
            // Cut sideways only, as the summary is.
            className="relative min-w-0 max-w-full truncate overflow-x-clip overflow-y-visible pl-4"
          >
            {at === 0 ? null : (
              <span aria-hidden="true" className="absolute left-1.5">
                {" · "}
              </span>
            )}
            {fact}
          </span>
        ))}
      </span>
    </span>
  );
}
