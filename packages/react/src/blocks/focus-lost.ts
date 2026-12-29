/**
 * Whether focus fell back to the page, as when its element was removed, or
 * sits where nobody sees it, as in a card hidden while its answer goes.
 */
export function focusLost(node: Element | null): boolean {
  const page = node?.ownerDocument;
  return (
    page !== undefined &&
    (page.activeElement === page.body ||
      page.activeElement?.closest("[hidden]") != null)
  );
}
