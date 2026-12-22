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
 * a whole number of px. The prototype card has no border: 32 padding + 16
 * label + 32 figure + 16 description + 2 × 4 gap = 104; on a phone 24 padding
 * and a 28 figure make 92.
 */
describe("StatCard 높이", () => {
  test("데스크톱 카드는 테두리 없이 안쪽 16·간격 4·라벨 16·숫자 32·설명 16이라 104px이다", () => {
    const { card, parts: rows, value } = parts();
    expect(rows).toHaveLength(3);
    const cardClasses = card.className.split(" ");
    expect(cardClasses).toContain("py-4");
    expect(cardClasses).toContain("gap-1");
    expect(cardClasses).toContain("border-0");
    expect(cardClasses).not.toContain("gap-3");
    expect(cardClasses).toContain("min-w-0");
    expect(cardClasses).toContain("bg-surface-sunken");
    expect(cardClasses).toContain("rounded-card");
    expect(cardClasses).not.toContain("rounded-none");
    expect(rows[0]?.classList.contains("text-caption")).toBe(true);
    expect(rows[0]?.classList.contains("text-muted-foreground")).toBe(true);
    expect(rows[0]?.classList.contains("leading-4")).toBe(true);
    expect(rows[2]?.classList.contains("leading-4")).toBe(true);
    expect(rows[2]?.classList.contains("text-subtle-foreground")).toBe(true);
    for (const row of rows) {
      expect(row.classList.contains("px-4")).toBe(true);
    }
    expect(value.classList.contains("text-number")).toBe(true);
    expect(2 * 16 + 16 + 32 + 16 + 2 * 4).toBe(104);
  });

  test("폰(max-md)에서는 안쪽 12, 숫자는 제목 크기 28이라 92px이다", () => {
    const { card, parts: rows, value } = parts();
    expect(card.classList.contains("max-md:py-3")).toBe(true);
    expect(value.classList.contains("max-md:text-title")).toBe(true);
    for (const row of rows) {
      expect(row.classList.contains("max-md:px-3")).toBe(true);
    }
    expect(2 * 12 + 16 + 28 + 16 + 2 * 4).toBe(92);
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
 * The prototype's three lines never wrap: the label and the figure stay on
 * one line, and a description too long for the card is cut with an ellipsis
 * instead of growing the card (a 104px card turned 120px in Japanese).
 */
describe("StatCard 한 줄", () => {
  test("라벨과 숫자는 줄을 바꾸지 않고 설명은 한 줄에서 말줄임이 된다", () => {
    const { parts: rows } = parts();
    expect(rows[0]?.classList.contains("whitespace-nowrap")).toBe(true);
    expect(rows[1]?.classList.contains("whitespace-nowrap")).toBe(true);
    expect(rows[2]?.classList.contains("truncate")).toBe(true);
  });

  test("글 설명은 잘려도 전체를 볼 수 있게 title로 단다", () => {
    const { parts: rows } = parts();
    expect(rows[2]?.getAttribute("title")).toBe("지난 7일");
  });

  test("숫자 설명에는 title을 달지 않는다", () => {
    const { container } = render(
      <StatCard label="연결된 저장소" value="7" description={42} />,
    );
    const note = container.querySelector<HTMLElement>(
      '[data-slot="stat-card"] > div:last-child',
    );
    expect(note?.textContent).toBe("42");
    expect(note?.hasAttribute("title")).toBe(false);
  });

  test("노드 설명에는 title을 달지 않는다", () => {
    const { container } = render(
      <StatCard
        label="연결된 저장소"
        value="7"
        description={<span>지난 7일</span>}
      />,
    );
    const note = container.querySelector<HTMLElement>(
      '[data-slot="stat-card"] > div:last-child',
    );
    expect(note?.textContent).toBe("지난 7일");
    expect(note?.hasAttribute("title")).toBe(false);
  });
});
