import { PRIVATE_CHANNELS_PENDING_REFETCH_MS } from "@werft-ai/core";

/**
 * A refetchInterval that reads a list once more soon after it opens. The
 * server leaves out what it could not yet confirm the reader may see and does
 * not say so, while it asks Slack in the background: so always, for everyone.
 */
export const readOnceMore = (query: { state: { dataUpdateCount: number } }) =>
  query.state.dataUpdateCount === 1
    ? PRIVATE_CHANNELS_PENDING_REFETCH_MS
    : false;

/** The page without the rows an older server lists for what it hides. */
export function shownOnly<
  Page extends { items: ReadonlyArray<{ withheld: boolean }> },
>(page: Page): Page {
  return { ...page, items: page.items.filter((item) => !item.withheld) };
}
