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
  expect(zone?.parentElement?.className.split(" ")).toContain(
    `[--werft-stack-gap:${gap}]`,
  );
}

/** A settings pane's sections sit 40px apart from 768px up, gap and stack gap alike. */
export function expectPaneGap(zone: Element | null): void {
  const parent = zone?.parentElement?.className.split(" ");
  expect(parent).toContain("md:gap-[var(--werft-space-settings-section)]");
  expect(parent).toContain(
    "md:[--werft-stack-gap:var(--werft-space-settings-section)]",
  );
}

/**
 * The whole `SECTIONS` rule on a parent: 32px apart below 768px (what the
 * 390px screen shows) and 40px from there up, gap and stack gap alike.
 */
export function expectSectionsGap(parent: Element | null | undefined): void {
  const classes = parent?.className.split(" ");
  // `flex-col` and `gap` only act on a flex box.
  expect(classes).toContain("flex");
  expect(classes).toContain("flex-col");
  expect(classes).toContain("gap-[var(--werft-space-section)]");
  expect(classes).toContain("[--werft-stack-gap:var(--werft-space-section)]");
  expect(classes).toContain("md:gap-[var(--werft-space-settings-section)]");
  expect(classes).toContain(
    "md:[--werft-stack-gap:var(--werft-space-settings-section)]",
  );
}
