import { expect } from "bun:test";

/**
 * A danger zone keeps 64px above itself minus the gap its parent already adds,
 * so a parent with a flex gap names that gap in `--werft-stack-gap`.
 */
export function expectStackGap(zone: Element | null, gap: string): void {
  expect(zone?.getAttribute("data-slot")).toBe("danger-zone");
  expect(zone?.parentElement?.className.split(" ")).toContain(
    `[--werft-stack-gap:${gap}]`,
  );
}
