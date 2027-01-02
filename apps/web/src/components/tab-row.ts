import { type RefObject, useEffect, useRef } from "react";

/**
 * A page's row of tabs: its rule runs the page's width, and on a phone it
 * slides sideways from edge to edge with no bar, a page margin beside the
 * first and the last tab. y stays hidden, as the underline's 1px overhang
 * would bring a vertical bar where bars take space.
 */
export const TAB_ROW =
  "w-auto justify-start overflow-x-auto overflow-y-hidden border-b [scrollbar-width:none] max-md:-mx-4 max-md:max-w-none max-md:scroll-px-4 max-md:px-4 md:w-full";

/**
 * On `Tabs` that hold their row alone: what the tabs switch starts as far under
 * the line as on every other page. The column names its own gap in
 * `--werft-stack-gap`.
 */
export const TABS_ALONE =
  "mb-[calc(var(--werft-space-tab-gap)-var(--werft-stack-gap,var(--werft-space-4)))]";

export const activeTabOf = (
  row: RefObject<HTMLElement | null>,
): HTMLElement | null =>
  row.current?.querySelector<HTMLElement>(
    '[role="tab"][data-state="active"]',
  ) ?? null;

/**
 * Keeps the chosen tab in what a phone shows of the row, also once the counts
 * or a font that came late widen the tabs. `drawn` is what the row's width
 * follows.
 */
export function useActiveTabInView(tab: string, drawn = "") {
  const row = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the tab or the row's width changes
  useEffect(() => {
    const bring = () =>
      activeTabOf(row)?.scrollIntoView?.({
        block: "nearest",
        inline: "nearest",
      });
    bring();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(bring);
    for (const one of row.current?.querySelectorAll('[role="tab"]') ?? [])
      watch.observe(one);
    return () => watch.disconnect();
  }, [tab, drawn]);
  return row;
}
