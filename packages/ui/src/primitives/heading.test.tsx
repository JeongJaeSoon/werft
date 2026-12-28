import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";
import { Heading } from "./heading.tsx";

const { render } = await setupDom();

const classesOf = (element: Element | null) =>
  (element?.className ?? "").split(" ");

describe("Heading", () => {
  test("h3부터는 카드 크기가 기본이고, size는 모양만 바꾼다", () => {
    for (const level of [1, 2, 3, 4, 5, 6] as const) {
      const { getByRole, unmount } = render(
        <Heading level={level}>제목</Heading>,
      );
      const heading = getByRole("heading", { level });
      expect(heading.tagName).toBe(`H${level}`);
      const card = level > 2;
      expect(heading.getAttribute("data-size")).toBe(card ? "card" : "section");
      expect(classesOf(heading)).toContain(card ? "text-control" : "text-part");
      unmount();
    }

    const { getByRole } = render(
      <Heading level={3} size="title">
        워크스페이스
      </Heading>,
    );
    const heading = getByRole("heading", { level: 3 });
    expect(heading.getAttribute("data-size")).toBe("title");
    expect(classesOf(heading)).toContain("text-title");
    for (const name of ["text-control", "text-part", "leading-5"])
      expect(classesOf(heading)).not.toContain(name);
  });
});
