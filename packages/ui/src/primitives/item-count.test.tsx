import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";

const { render } = await setupDom();
const { ItemCount } = await import("./item-count.tsx");

function pill(node: React.ReactNode): HTMLElement | null {
  const { container } = render(<span>{node}</span>);
  return container.querySelector<HTMLElement>('[data-slot="item-count"]');
}

describe("ItemCount", () => {
  test("attention 배지는 아이콘 없이 높이 18·최소 폭 18·좌우 5의 숫자이다", () => {
    const badge = pill(
      <ItemCount tone="attention" count={3} countLabel="답할 요청 3개" />,
    );
    expect(badge?.querySelectorAll("svg")).toHaveLength(0);
    expect(badge?.textContent).toBe("3");
    const classes = (badge?.className ?? "").split(" ");
    for (const name of [
      "h-4.5",
      "min-w-4.5",
      "px-1.25",
      "text-caption",
      "font-medium",
      "leading-none",
    ]) {
      expect(classes).toContain(name);
    }
    expect(classes).not.toContain("h-4");
  });

  test("danger 배지는 아이콘을 남긴다", () => {
    const badge = pill(
      <ItemCount tone="danger" count={2} countLabel="실패 2개" />,
    );
    expect(badge?.querySelectorAll("svg")).toHaveLength(1);
    expect(badge?.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    expect(badge?.textContent).toBe("2");
  });

  test("danger 배지는 높이 16·최소 폭 16·아이콘과 수 사이 2·줄 높이 14·좌우 6이다", () => {
    const badge = pill(
      <ItemCount tone="danger" count={2} countLabel="실패 2개" />,
    );
    const classes = (badge?.className ?? "").split(" ");
    for (const name of [
      "h-4",
      "min-w-4",
      "gap-0.5",
      "leading-[14px]",
      "px-1.5",
    ]) {
      expect(classes).toContain(name);
    }
    expect(classes).not.toContain("h-4.5");
  });

  test("개수 없는 attention은 그릴 것이 없고 countLabel만 읽힌다", () => {
    const { container } = render(
      <span>
        <ItemCount tone="attention" count={undefined} countLabel="답할 요청" />
      </span>,
    );
    expect(container.querySelector('[data-slot="item-count"]')).toBeNull();
    expect(container.querySelector(".sr-only")?.textContent).toBe("답할 요청");
    // The space keeps the label's name apart from the words before it.
    expect(container.textContent).toBe(" 답할 요청");
  });

  test("compact는 14px 알약 그대로이고 아이콘이 없다", () => {
    const badge = pill(
      <ItemCount
        tone="attention"
        count={3}
        countLabel="답할 요청 3개"
        compact={true}
      />,
    );
    const classes = (badge?.className ?? "").split(" ");
    expect(classes).toContain("h-3.5");
    expect(classes).toContain("min-w-3.5");
    expect(classes).toContain("px-0.75");
    expect(badge?.querySelectorAll("svg")).toHaveLength(0);
  });

  test('compact="tab"은 16px 알약에 좌우 4이고 10px 글자를 그대로 쓴다', () => {
    const badge = pill(
      <ItemCount
        tone="attention"
        count={3}
        countLabel="답할 요청 3개"
        compact="tab"
      />,
    );
    const classes = (badge?.className ?? "").split(" ");
    for (const name of [
      "inline-grid",
      "place-items-center",
      "rounded-full",
      "border",
      "h-4",
      "min-w-4",
      "px-1",
      "text-[length:var(--werft-text-3xs)]",
      "font-medium",
      "leading-none",
    ]) {
      expect(classes).toContain(name);
    }
    for (const name of ["h-3.5", "min-w-3.5", "px-0.75"]) {
      expect(classes).not.toContain(name);
    }
    expect(badge?.querySelectorAll("svg")).toHaveLength(0);
  });

  test("화면 읽기 글은 countLabel 그대로이고 배지는 숨는다", () => {
    const { container } = render(
      <span>
        <ItemCount tone="attention" count={3} countLabel="답할 요청 3개" />
      </span>,
    );
    expect(container.textContent?.trim()).toBe("3답할 요청 3개");
    expect(
      container
        .querySelector('[data-slot="item-count"]')
        ?.getAttribute("aria-hidden"),
    ).toBe("true");
    expect(container.querySelector(".sr-only")?.textContent).toBe(
      "답할 요청 3개",
    );
  });
});
