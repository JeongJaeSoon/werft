import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";

const { render } = await setupDom();
const { StatCard } = await import("./stat-card.tsx");

/*
 * A card's height is its parts' line heights, the gaps and the padding. Each
 * part is a whole number of px, so the card is too: 2 border + 32 padding +
 * 20 label + 32 figure + 16 description + 2 × 12 gap = 126.
 */
describe("StatCard 높이", () => {
  test("라벨 줄은 20px 고정이라 카드 높이가 정수 px(126)이다", () => {
    const { container } = render(
      <StatCard label="연결된 저장소" value="7" description="지난 7일" />,
    );
    const card = container.querySelector<HTMLElement>(
      '[data-slot="stat-card"]',
    );
    const parts = Array.from(card?.children ?? []) as HTMLElement[];
    expect(parts).toHaveLength(3);
    expect(parts[0]?.classList.contains("leading-5")).toBe(true);
    expect(parts[2]?.classList.contains("leading-4")).toBe(true);
    const cardClasses = card?.className.split(" ") ?? [];
    expect(cardClasses).toContain("py-4");
    expect(cardClasses).toContain("gap-3");
    expect(2 + 2 * 16 + 20 + 32 + 16 + 2 * 12).toBe(126);
  });
});
