import { afterEach, describe, expect, test } from "bun:test";
import {
  resizeViewport,
  setupDom,
  setupUser,
  setViewport,
} from "@werft-ai/ui/test-support/dom";
import { expectSectionsGap } from "../../test-support/stack-gap.ts";

const { render, within } = await setupDom();
const { I18nProvider } = await import("../../i18n/i18n.tsx");
const { SectionNavLayout } = await import("./section-nav.tsx");

afterEach(() => setViewport({ width: 1440, height: 900 }));

const GROUPS = [
  {
    items: [
      { id: "a", label: "앱" },
      { id: "b", label: "채널" },
    ],
  },
  {
    label: "관리",
    items: [
      { id: "log", label: "기록" },
      { id: "c", label: "위험 구역" },
    ],
  },
] as const;

function renderPage(locale: "ko" | "en" = "ko") {
  return render(
    <I18nProvider locale={locale}>
      <SectionNavLayout label="Slack 구역" groups={GROUPS}>
        {["a", "b", "log", "c"].map((id) => (
          <section key={id} id={id} tabIndex={-1}>
            {id} 본문
          </section>
        ))}
      </SectionNavLayout>
    </I18nProvider>,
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
    ).toEqual(["#a", "#b", "#log", "#c"]);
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

  test("폰에서 구역 시트의 닫기 단추는 화면 언어로 읽힌다", async () => {
    await resizeViewport(390);
    renderPage("en");
    const user = await setupUser();
    await user.click(
      within(document.body).getByRole("button", { name: /^Slack 구역/ }),
    );
    expect(
      within(document.body).getByRole("button", { name: "Close" }),
    ).not.toBeNull();
  });
});
