import { expect } from "bun:test";

const OWN_TOP = "mt-[calc(var(--werft-space-16)-var(--werft-stack-gap,0px))]";

/**
 * A danger zone keeps 64px above itself minus the gap its parent already adds,
 * so a parent with a flex gap names that gap in `--werft-stack-gap`. The zone
 * must still carry its own top margin: a screen passing its own `mt-*` would
 * replace it (tailwind-merge) and the distance would fall back to the gap.
 */
export function expectStackGap(zone: Element | null, gap: string): void {
  expect(zone?.getAttribute("data-slot")).toBe("danger-zone");
  expect(zone?.className.split(" ")).toContain(OWN_TOP);
  // A page's part is wrapped without a box of its own.
  const stack = zone?.parentElement?.closest(":not(.contents)");
  expect(stack?.className.split(" ")).toContain(`[--werft-stack-gap:${gap}]`);
}

/** A settings pane's sections sit 32px apart at every width, gap and stack gap alike. */
export function expectPaneGap(zone: Element | null): void {
  const parent = zone?.parentElement?.closest(":not(.contents)")?.className;
  expect(parent).toMatch(/(^| )gap-(8|\[var\(--werft-space-section\)\])( |$)/);
  expect(parent).toMatch(
    /\[--werft-stack-gap:var\(--werft-space-(8|section)\)\]/,
  );
  expect(parent).not.toContain("md:gap-");
}

/** The whole `SECTIONS` rule on a parent: 32px apart, gap and stack gap alike. */
export function expectSectionsGap(parent: Element | null | undefined): void {
  const classes = parent?.className.split(" ");
  // `flex-col` and `gap` only act on a flex box.
  expect(classes).toContain("flex");
  expect(classes).toContain("flex-col");
  expect(classes).toContain("gap-[var(--werft-space-section)]");
  expect(classes).toContain("[--werft-stack-gap:var(--werft-space-section)]");
}
