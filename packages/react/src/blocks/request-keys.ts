import type { KeyboardEvent } from "react";

const TITLES = "[data-request]:not([hidden]) article";

/** The buttons on a request's own line, the sentence first. */
const lineOf = (row: Element | null | undefined) => [
  ...(row?.querySelectorAll<HTMLElement>(
    ":scope > div:first-child button:not(:disabled)",
  ) ?? []),
];

/**
 * The keys between the message box and the requests on it, for the element
 * that holds both. From an empty box the up arrow goes to the nearest
 * request; there the arrows move along and between the lines, and Escape goes
 * back to the box. What is typed never reaches a request.
 */
export function requestKeys(event: KeyboardEvent<HTMLElement>): void {
  if (
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.nativeEvent.isComposing
  )
    return;
  const target = event.target as HTMLElement;
  const foot = event.currentTarget;
  const box = () =>
    foot.querySelector<HTMLTextAreaElement>(
      "[data-slot=composer] textarea:not(:disabled)",
    );
  const rows = [...foot.querySelectorAll(TITLES)];
  const go = (to: HTMLElement | null | undefined) => {
    if (!to) return;
    event.preventDefault();
    to.focus();
  };
  if (target === box()) {
    if (event.key === "ArrowUp" && box()?.value === "")
      go(lineOf(rows.at(-1))[0]);
    return;
  }
  const at = rows.findIndex((row) => row.contains(target));
  if (at === -1 || target.tagName !== "BUTTON") return;
  if (event.key === "Escape") {
    go(box());
    return;
  }
  const line = lineOf(rows[at]);
  const along = line.indexOf(target);
  if (along === -1) return;
  if (event.key === "ArrowLeft") go(line[along - 1]);
  else if (event.key === "ArrowRight") go(line[along + 1]);
  else if (event.key === "ArrowUp") go(lineOf(rows[at - 1])[0]);
  else if (event.key === "ArrowDown") go(lineOf(rows[at + 1])[0] ?? box());
}
