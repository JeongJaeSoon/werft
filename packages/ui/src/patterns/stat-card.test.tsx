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
 * A card's height is its parts' line heights, the gaps and the padding, each
 * a whole number of px. The card's edge is a shadow, so it adds nothing: 32
 * padding + 20 label + 32 figure + 16 description + 2 × 4 gap = 108.
 */
describe("StatCard 높이", () => {
  test("데스크톱 카드는 테두리 없이 안쪽 16·간격 4·라벨 20·숫자 32·설명 16이라 108px이다", () => {
    const { card, parts: rows, value } = parts();
    expect(rows).toHaveLength(3);
    const cardClasses = card.className.split(" ");
    expect(cardClasses).toContain("py-4");
    expect(cardClasses).toContain("gap-1");
    expect(cardClasses).not.toContain("border");
    expect(cardClasses).toContain("shadow-card");
    expect(cardClasses).not.toContain("gap-3");
    expect(cardClasses).toContain("min-w-0");
    expect(cardClasses).toContain("bg-card");
    expect(cardClasses).toContain("rounded-card");
    expect(cardClasses).not.toContain("rounded-none");
    expect(rows[0]?.classList.contains("text-description")).toBe(true);
    expect(rows[0]?.classList.contains("text-muted-foreground")).toBe(true);
    expect(rows[0]?.classList.contains("leading-5")).toBe(true);
    expect(rows[2]?.classList.contains("leading-4")).toBe(true);
    expect(rows[2]?.classList.contains("text-subtle-foreground")).toBe(true);
    for (const row of rows) {
      expect(row.classList.contains("px-4")).toBe(true);
    }
    expect(value.classList.contains("text-number")).toBe(true);
  });

  test("폰(max-md)에서는 안쪽만 12로 줄고 숫자 크기는 그대로다", () => {
    const { card, parts: rows, value } = parts();
    expect(card.classList.contains("max-md:py-3")).toBe(true);
    expect(value.className).not.toContain("max-md:text-");
    for (const row of rows) {
      expect(row.classList.contains("max-md:px-3")).toBe(true);
    }
  });

  test("차트 줄도 폰에서 안쪽 12다", () => {
    const { container } = render(
      <StatCard
        label="연결된 저장소"
        value="7"
        chart={<svg aria-hidden="true" />}
        description="지난 7일"
      />,
    );
    const chart = container.querySelector<HTMLElement>(
      '[data-slot="stat-card-chart"]',
    );
    expect(chart?.classList.contains("px-4")).toBe(true);
    expect(chart?.classList.contains("max-md:px-3")).toBe(true);
    expect(chart?.nextElementSibling?.textContent).toBe("지난 7일");
  });
});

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
