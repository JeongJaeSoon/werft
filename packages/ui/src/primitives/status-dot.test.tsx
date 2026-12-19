import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";

const { render } = await setupDom();
const { StatusText } = await import("./status-dot.tsx");

describe("StatusDot run", () => {
  test("진행 중 점은 돌지 않는 8px 채운 점이다", () => {
    const { container } = render(<StatusText status="run">진행 중</StatusText>);
    const dot = container.querySelector<HTMLElement>("[data-slot=status-dot]");
    const classes = (dot?.className ?? "").split(" ");
    expect(classes).toContain("size-2");
    expect(classes).toContain("bg-(color:--werft-color-status-dot-run)");
    expect(classes).not.toContain("animate-spin");
    expect(classes).not.toContain("border-r-transparent");
    expect(dot?.style.animationDuration).toBe("");
  });
});

describe("StatusText", () => {
  test("점과 글 사이는 6px(gap-1.5)이고 8px(gap-2)가 아니다", () => {
    const { getByText } = render(<StatusText status="done">활성</StatusText>);
    const classes = getByText("활성").className.split(" ");
    expect(classes).toContain("gap-1.5");
    expect(classes).not.toContain("gap-2");
  });

  test("호출하는 쪽의 className이 한 줄 꼴과 간격을 이어받아 더해진다", () => {
    const { getByText } = render(
      <StatusText status="failed" className="items-start whitespace-normal">
        한도 초과
      </StatusText>,
    );
    const classes = getByText("한도 초과").className.split(" ");
    expect(classes).toContain("gap-1.5");
    expect(classes).toContain("items-start");
  });
});
