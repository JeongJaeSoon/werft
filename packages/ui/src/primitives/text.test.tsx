import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";
import { Text, type TextProps } from "./text.tsx";

const { render } = await setupDom();

function classesOf(props: TextProps): string[] {
  const { container, unmount } = render(<Text {...props}>글</Text>);
  const classes = (
    container.querySelector("[data-slot=text]")?.className ?? ""
  ).split(" ");
  unmount();
  return classes;
}

describe("Text", () => {
  test("as가 요소를 고르고 기본은 p다", () => {
    for (const as of ["p", "span", "div"] as const) {
      const { container, unmount } = render(<Text as={as}>글</Text>);
      expect(container.querySelector("[data-slot=text]")?.tagName).toBe(
        as.toUpperCase(),
      );
      unmount();
    }
    const { container } = render(<Text>글</Text>);
    expect(container.querySelector("[data-slot=text]")?.tagName).toBe("P");
  });

  test("호출자의 크기 클래스가 variant의 줄을 지우지 않고, 호출자의 leading은 그것을 대신한다", () => {
    const meta = classesOf({ variant: "meta", className: "text-caption" });
    expect(meta).toContain("leading-5");
    const own = classesOf({ variant: "meta", className: "leading-6" });
    expect(own).toContain("leading-6");
    expect(own).not.toContain("leading-5");
    for (const className of [
      "text-lg/8",
      "text-[15px]/6",
      "text-[calc(1rem+2px)]/6",
      "text-(length:--my-size)/6",
    ]) {
      const shorthand = classesOf({ className });
      expect(shorthand).toContain(className);
      expect(shorthand).not.toContain("leading-5");
    }
  });

  test("변형이 붙은 leading과 색 투명도는 기본 줄을 지우지 않는다", () => {
    const responsive = classesOf({
      variant: "meta",
      className: "md:leading-6",
    });
    expect(responsive).toContain("md:leading-6");
    expect(responsive).toContain("leading-5");
    const hover = classesOf({ className: "hover:leading-6" });
    expect(hover).toContain("leading-5");
    for (const className of [
      "text-foreground/80",
      "text-[#123456]/80",
      "text-[color:var(--brand)]/80",
    ]) {
      const faded = classesOf({ className });
      expect(faded).toContain(className);
      expect(faded).toContain("leading-5");
    }
  });

  test("span으로 자를 때는 잘릴 상자를 만든다", () => {
    const span = classesOf({ as: "span", truncate: true });
    for (const name of ["truncate", "inline-block", "max-w-full"])
      expect(span).toContain(name);
    const p = classesOf({ truncate: true });
    expect(p).not.toContain("inline-block");
  });
});
