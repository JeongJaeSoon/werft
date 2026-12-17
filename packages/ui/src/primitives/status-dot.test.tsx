import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";

const { render } = await setupDom();
const { StatusText } = await import("./status-dot.tsx");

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
