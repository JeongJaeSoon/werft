import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";
import { Badge } from "./badge.tsx";
import { StatusDot } from "./status-dot.tsx";

const { render } = await setupDom();

const classesOf = (element: Element | null | undefined) =>
  (element?.className ?? "").split(" ");

describe("StatusDot", () => {
  test("8px 원을 상태 토큰으로 칠하고 화면 낭독기에서 숨는다", () => {
    const { container } = render(<StatusDot status="wait" />);
    const dot = container.querySelector("[data-slot=status-dot]");
    expect(dot?.getAttribute("aria-hidden")).toBe("true");
    const classes = classesOf(dot);
    expect(classes).toContain("size-2");
    expect(classes).toContain("bg-(color:--werft-color-status-dot-wait)");
  });
});

describe("Badge", () => {
  test("기본 variant는 그대로 gray이고 점이 없다", () => {
    const { container } = render(<Badge>초안</Badge>);
    const badge = container.querySelector("[data-slot=badge]");
    expect(classesOf(badge)).toContain("bg-(color:--werft-tone-neutral-bg)");
    expect(badge?.querySelector("[data-slot=status-dot]")).toBeNull();
    expect(badge?.textContent).toBe("초안");
  });

  test("점이 없으면 children을 그대로 넘겨 dangerouslySetInnerHTML도 그대로 쓴다", () => {
    const { container } = render(
      // biome-ignore lint/security/noDangerouslySetInnerHtml: the existing prop this test pins
      <Badge dangerouslySetInnerHTML={{ __html: "<b>초안</b>" }} />,
    );
    const badge = container.querySelector("[data-slot=badge]");
    expect(badge?.innerHTML).toBe("<b>초안</b>");
  });

  test("dot은 글자 앞에 상태 점을 두고, 이름은 글자가 맡는다", () => {
    const { getByText } = render(
      <Badge variant="blue" dot="done">
        끝남
      </Badge>,
    );
    const badge = getByText("끝남");
    const first = badge.firstElementChild;
    expect(first?.getAttribute("data-slot")).toBe("status-dot");
    expect(first?.getAttribute("data-status")).toBe("done");
    expect(badge.textContent).toBe("끝남");
  });

  test("포커스는 focus-ring 2px outline이다", () => {
    const { container } = render(<Badge>초안</Badge>);
    const classes = classesOf(container.querySelector("[data-slot=badge]"));
    expect(classes).toContain("focus-visible:outline-2");
    expect(classes).toContain("focus-visible:outline-offset-2");
    expect(classes).toContain("focus-visible:outline-focus-ring");
    expect(classes).not.toContain("focus-visible:ring-ring/50");
  });

  test("asChild에서는 점을 그리지 않고 자식 하나가 배지가 된다", () => {
    const { container } = render(
      <Badge asChild dot="run">
        <a href="#x">링크</a>
      </Badge>,
    );
    const badge = container.querySelector("[data-slot=badge]");
    expect(badge?.tagName).toBe("A");
    expect(badge?.querySelector("[data-slot=status-dot]")).toBeNull();
  });
});
