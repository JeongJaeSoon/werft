import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";
import { Page } from "./page-frame.tsx";

const { render } = await setupDom();

describe("Page", () => {
  test("머리 오른쪽 슬롯은 여러 요소를 순서대로 받는다", () => {
    const { getByRole, container } = render(
      <Page
        title="세션"
        description="에이전트가 맡은 일을 봅니다."
        actions={
          <>
            <button type="button">보기 전환</button>
            <button type="button">새 세션</button>
          </>
        }
      >
        <section>목록</section>
      </Page>,
    );
    expect(getByRole("heading", { level: 1, name: "세션" })).toBeTruthy();
    const header = container.querySelector('[data-slot="page-header"]');
    expect(
      [...(header?.querySelectorAll("button") ?? [])].map((b) => b.textContent),
    ).toEqual(["보기 전환", "새 세션"]);
    const sections = header?.nextElementSibling;
    expect(sections?.className).toContain("gap-[var(--werft-space-section)]");
    expect(sections?.textContent).toBe("목록");
  });
});
