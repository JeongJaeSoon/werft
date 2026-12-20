import { describe, expect, test } from "bun:test";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import { expectSectionsGap } from "../../test-support/stack-gap.ts";

const { render, within } = await setupDom();
const { SectionNavLayout } = await import("./section-nav.tsx");

const GROUPS = [
  { items: [{ id: "a", label: "앱" }] },
  { label: "관리", items: [{ id: "c", label: "위험 구역" }] },
] as const;

function renderPage() {
  return render(
    <SectionNavLayout label="Slack 구역" groups={GROUPS}>
      {["a", "c"].map((id) => (
        <section key={id} id={id} tabIndex={-1}>
          {id} 본문
        </section>
      ))}
    </SectionNavLayout>,
  );
}

// The scroll rules are pinned in the ui package's side-nav-sections test.
describe("SectionNavLayout", () => {
  test("label은 목차의 이름이고 구역은 한 열에 설정 구역 간격으로 놓인다", () => {
    renderPage();
    const body = within(document.body);
    const nav = body.getByRole("navigation", { name: "Slack 구역" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual(["#a", "#c"]);
    const column = document.getElementById("a")?.parentElement;
    expectSectionsGap(column);
  });

  test("링크를 누르면 같은 id의 구역으로 포커스가 가고 해시는 그대로다", async () => {
    renderPage();
    const user = await setupUser();
    await user.click(
      within(document.body).getByRole("link", { name: "위험 구역" }),
    );
    expect(document.activeElement === document.getElementById("c")).toBe(true);
    expect(window.location.hash).toBe("");
  });
});
