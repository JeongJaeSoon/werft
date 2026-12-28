import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";

const { render } = await setupDom();
const { StatCard } = await import("./stat-card.tsx");

function parts(): {
  card: HTMLElement;
  parts: HTMLElement[];
  value: HTMLElement;
} {
  const { container } = render(
    <StatCard label="연결된 저장소" value="7" description="지난 7일" />,
  );
  const card = container.querySelector<HTMLElement>('[data-slot="stat-card"]');
  const value = container.querySelector<HTMLElement>(
    '[data-slot="stat-value"]',
  );
  if (!card || !value) throw new Error("StatCard did not render");
  return { card, parts: Array.from(card.children) as HTMLElement[], value };
}

/*
 * The label and the figure stay on one line. A note longer than the card
 * wraps: cut short, a phone or a touch screen has no way to read the rest.
 */
describe("StatCard 줄바꿈", () => {
  test("the stat card hint wraps instead of clipping", () => {
    const { parts: rows } = parts();
    expect(rows[0]?.classList.contains("whitespace-nowrap")).toBe(true);
    expect(rows[1]?.classList.contains("whitespace-nowrap")).toBe(true);
    const hint = rows[2]?.className.split(" ") ?? [];
    expect(hint).toContain("[overflow-wrap:anywhere]");
    for (const clips of ["truncate", "whitespace-nowrap", "overflow-hidden"])
      expect(hint).not.toContain(clips);
  });
});
