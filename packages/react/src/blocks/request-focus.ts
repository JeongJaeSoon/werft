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

// While another answer is on its way the buttons are off; the next card's
// folded input still takes focus.
export function nextRequest(root: HTMLElement | null) {
  const shown = (selector: string) =>
    Array.from(root?.querySelectorAll<HTMLElement>(selector) ?? []).find(
      (node) => node.closest("[hidden]") === null,
    );
  return (
    shown("li button:not(:disabled), li input:not(:disabled)") ??
    shown("li summary")
  );
}

/** The title of the section the list sits in, made able to take focus. */
export function listTitle(root: HTMLElement | null) {
  const title = root?.closest("section")?.querySelector<HTMLElement>("h2, h3");
  if (title && !title.hasAttribute("tabindex")) title.tabIndex = -1;
  return title ?? undefined;
}
