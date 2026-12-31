/*
 * The one column of a settings page (`PageFrame fit="settings"`): its head,
 * tabs, sections, tables and cards are all `--werft-w-settings` wide. From
 * 1280px a page's contents list stands to the left of the column, and the
 * column starts after it. A window too narrow for both takes the width from
 * the column of a page with a list alone.
 */
export const FIT = "in-data-[fit=settings]:max-w-(--werft-w-settings)";
/** The page's body: the column, and its contents list beside it. */
export const FIT_BODY = `${FIT} xl:in-data-[fit=settings]:has-data-[slot=side-nav]:max-w-[calc(var(--werft-w-settings)+var(--werft-layout-toc-width)+2rem)]`;
/** Which side of the page its contents list stands on, from 1280px. */
export const TOC_SIDE = "xl:flex-row";
