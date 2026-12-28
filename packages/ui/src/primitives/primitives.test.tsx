import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";
import { Badge } from "./badge.tsx";
import { Button } from "./button.tsx";
import { Card, CardTitle } from "./card.tsx";
import { Checkbox } from "./checkbox.tsx";
import { Input } from "./input.tsx";
import { NativeSelect, NativeSelectOption } from "./native-select.tsx";
import { Textarea } from "./textarea.tsx";

const { render } = await setupDom();

describe("Button", () => {
  test("채운 단추는 자기 바탕색의 1px 테두리를 가져 테두리 있는 단추와 폭이 같다", () => {
    const render1 = (variant: "default" | "destructive" | "outline") =>
      (
        render(
          <Button type="button" variant={variant}>
            새 에이전트
          </Button>,
        ).container.querySelector("button")?.className ?? ""
      ).split(" ");
    const filled = render1("default");
    expect(filled).toContain("border");
    expect(filled).toContain("border-primary");
    expect(filled).toContain("bg-primary");
    const destructive = render1("destructive");
    expect(destructive).toContain("border");
    expect(destructive).toContain("border-destructive-solid");
    expect(destructive).toContain("bg-destructive-solid");
    expect(render1("outline")).toContain("border");
  });

  test("icon-sm은 28px 정사각형이다", () => {
    const { getByRole } = render(
      <Button type="button" size="icon-sm" aria-label="복사" />,
    );
    const button = getByRole("button", { name: "복사" });
    expect(button.getAttribute("data-size")).toBe("icon-sm");
    expect(button.className.split(" ")).toContain(
      "size-[var(--werft-control-height-sm)]",
    );
  });

  test("비활성은 다른 컨트롤과 같은 0.5로 흐려지고 누를 수 없다", () => {
    const { getByRole } = render(
      <Button type="button" disabled={true}>
        저장
      </Button>,
    );
    const classes = getByRole("button").className.split(" ");
    expect(classes).toContain("disabled:opacity-50");
    expect(classes).toContain("disabled:pointer-events-none");
  });

  test("aria-disabled도 0.5로 흐려지지만 포인터를 막지 않고 포커스를 지킨다", () => {
    const { getByRole } = render(
      <Button type="button" aria-disabled={true}>
        저장 중
      </Button>,
    );
    const button = getByRole("button", { name: "저장 중" });
    const classes = button.className.split(" ");
    expect(classes).toContain("aria-disabled:opacity-50");
    expect(classes.filter((c) => c.startsWith("aria-disabled:"))).toEqual([
      "aria-disabled:opacity-50",
    ]);
    button.focus();
    expect(document.activeElement === button).toBe(true);
  });

  test("호출자가 지정한 aria-disabled 투명도가 기본값을 이긴다", () => {
    const { getByRole } = render(
      <Button
        type="button"
        aria-disabled={true}
        className="aria-disabled:opacity-70"
      >
        만들기
      </Button>,
    );
    const classes = getByRole("button").className.split(" ");
    expect(classes).toContain("aria-disabled:opacity-70");
    expect(classes).not.toContain("aria-disabled:opacity-50");
  });

  test("asChild면 버튼을 겹치지 않고 자식 링크에 모양을 입힌다", () => {
    const { container } = render(
      <Button asChild={true} variant="outline">
        <a href="/agents">에이전트</a>
      </Button>,
    );
    const link = container.querySelector("a");
    expect(container.querySelector("button")).toBeNull();
    expect(link?.getAttribute("data-slot")).toBe("button");
    expect(link?.className.split(" ")).toContain("shadow-control");
  });

  test("motion-reduce에서 transition을 끈다", () => {
    const { getByRole } = render(<Button type="button">확인</Button>);
    expect(getByRole("button").className).toContain(
      "motion-reduce:transition-none",
    );
  });
});

describe("포커스", () => {
  const OUTLINE = [
    "focus-visible:outline-2",
    "focus-visible:outline-offset-2",
    "focus-visible:outline-focus-ring",
  ];

  test("조작 부품은 링 없이 2px 외곽선 하나로 포커스를 그린다", () => {
    const { container } = render(
      <>
        <Button type="button">확인</Button>
        <Input aria-label="이름" />
        <NativeSelect aria-label="상태">
          <NativeSelectOption value="all">전체</NativeSelectOption>
        </NativeSelect>
        <Textarea aria-label="메모" />
        <Checkbox aria-label="동의" />
      </>,
    );
    const slots = ["button", "input", "native-select", "textarea", "checkbox"];
    for (const slot of slots) {
      const node = container.querySelector(`[data-slot="${slot}"]`);
      const classes = node?.className.split(" ") ?? [];
      expect({
        slot,
        missing: OUTLINE.filter((c) => !classes.includes(c)),
      }).toEqual({ slot, missing: [] });
      expect({
        slot,
        ring: classes.filter((c) => /(^|:)ring(-|$)|outline-none/.test(c)),
      }).toEqual({ slot, ring: [] });
    }
  });

  test("일부만 고른 체크박스는 고른 것처럼 채우고 체크 대신 줄을 보인다", () => {
    const { getByRole } = render(
      <Checkbox aria-label="모두 고르기" checked="indeterminate" />,
    );
    const box = getByRole("checkbox", { name: "모두 고르기" });
    expect(box.getAttribute("aria-checked")).toBe("mixed");
    const classes = box.className.split(" ");
    expect(classes).toContain("data-[state=indeterminate]:bg-primary");
    expect(classes).toContain("data-[state=indeterminate]:border-primary");
    const icons = Array.from(box.querySelectorAll("svg"));
    expect(icons.map((icon) => icon.getAttribute("class"))).toEqual([
      expect.stringContaining("group-data-[state=indeterminate]:hidden"),
      expect.stringContaining("group-data-[state=indeterminate]:block"),
    ]);
  });
});

describe("Badge · Card", () => {
  test("data-slot으로 자기 자리를 밝힌다", () => {
    const { container } = render(
      <Card>
        <CardTitle>결제 담당</CardTitle>
        <Badge variant="gray">초안</Badge>
      </Card>,
    );
    expect(
      [...container.querySelectorAll("[data-slot]")].map((node) =>
        node.getAttribute("data-slot"),
      ),
    ).toEqual(["card", "card-title", "badge"]);
  });
});
