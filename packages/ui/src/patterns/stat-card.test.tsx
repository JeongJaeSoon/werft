import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";

const { render } = await setupDom();
const { StatCard } = await import("./stat-card.tsx");

describe("StatCard", () => {
  test("회색 면에 테두리 없이 모서리 카드와 안쪽 16을 갖는다", () => {
    const { container } = render(
      <StatCard label="이번 주 세션" value="128" description="설명" />,
    );
    const card = container.querySelector("[data-slot=stat-card]");
    const classes = card?.className.split(" ") ?? [];
    expect(classes).not.toContain("border");
    expect(classes).toContain("bg-(color:--werft-color-surface-sunken)");
    expect(classes).toContain("rounded-card");
    expect(classes).toContain("p-4");
    expect(classes).toContain("max-md:p-3");
  });

  test("설명은 한 줄로 줄이고 이름은 12/16 흐린 글이다", () => {
    const { getByText } = render(
      <StatCard label="이번 주 세션" value="128" description="설명" />,
    );
    expect(getByText("설명").className.split(" ")).toContain("truncate");
    const label = getByText("이번 주 세션").className.split(" ");
    expect(label).toContain("text-caption");
    expect(label).toContain("leading-4");
  });
});
