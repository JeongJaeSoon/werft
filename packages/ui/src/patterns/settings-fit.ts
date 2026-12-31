/*
 * The one column of a settings page (`PageFrame fit="settings"`): its head,
 * tabs, sections, tables and cards are all `--werft-w-settings` wide from the
 * frame's left edge. From 1280px a page's contents list stands to the right of
 * that column, so every settings page leaves it room, with a list or without:
 * going from one to the next moves no edge.
 */
export const FIT =
  "in-data-[fit=settings]:max-w-(--werft-w-settings) xl:in-data-[fit=settings]:max-w-[min(var(--werft-w-settings),100%-var(--werft-layout-toc-width)-2rem)]";
export const FIT_WITH_TOC =
  "xl:in-data-[fit=settings]:w-[calc(100%+var(--werft-layout-toc-width)+2rem)]";
