/** The page without the rows an older server lists for what it hides. */
export function shownOnly<
  Page extends { items: ReadonlyArray<{ withheld: boolean }> },
>(page: Page): Page {
  return { ...page, items: page.items.filter((item) => !item.withheld) };
}
