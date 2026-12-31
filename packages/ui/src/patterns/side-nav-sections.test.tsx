import { afterEach, describe, expect, mock, test } from "bun:test";

import {
  resizeViewport,
  setupDom,
  setupUser,
  setViewport,
  stubPrefersReducedMotion,
} from "../test-support/dom.ts";

const { render, act, fireEvent, within } = await setupDom();
const { SideNavSections } = await import("./side-nav.tsx");

afterEach(() => setViewport({ width: 1440, height: 900 }));

// Testing Library's own `screen` stays bound to the first window of the run.
const screen = () => within(document.body);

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
  { label: "비어 있음", items: [] },
] as const;

function renderPage() {
  return render(
    <SideNavSections
      aria-label="Slack 구역"
      closeLabel="구역 닫기"
      groups={GROUPS}
    >
      {["a", "b", "log", "c"].map((id) => (
        <section key={id} id={id} tabIndex={-1}>
          {id} 본문
        </section>
      ))}
    </SideNavSections>,
  );
}

interface Layout {
  readonly tops: Readonly<Record<string, number>>;
  readonly hidden?: readonly string[];
  readonly scrollY?: number;
  readonly scrollHeight?: number;
  readonly clientHeight?: number;
}

/**
 * happy-dom has no layout: state where each section sits, then scroll. One
 * left out is hidden.
 */
async function scrollTo({
  tops,
  hidden = [],
  scrollY = 0,
  scrollHeight = 3000,
  clientHeight = 900,
}: Layout): Promise<void> {
  for (const id of ["a", "b", "log", "c"]) {
    const element = document.getElementById(id) as HTMLElement;
    element.getBoundingClientRect = () =>
      ({ top: tops[id] ?? 0 }) as unknown as DOMRect;
    element.getClientRects = () =>
      (hidden.includes(id) || tops[id] === undefined
        ? []
        : [{}]) as unknown as DOMRectList;
  }
  const root = document.documentElement;
  Object.defineProperty(root, "clientHeight", {
    configurable: true,
    value: clientHeight,
  });
  Object.defineProperty(root, "scrollHeight", {
    configurable: true,
    value: scrollHeight,
  });
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    value: scrollY,
  });
  await act(async () => {
    fireEvent.scroll(window);
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  });
}

const current = () =>
  screen()
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "location")
    .map((link) => link.textContent);

describe("SideNavSections", () => {
  test("구역 링크는 #id를 가리키고 비어 있지 않은 그룹만 머리말과 함께 그린다", () => {
    renderPage();
    const nav = screen().getByRole("navigation", { name: "Slack 구역" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "앱",
      "채널",
      "기록",
      "위험 구역",
    ]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "#a",
      "#b",
      "#log",
      "#c",
    ]);
    expect(
      within(nav)
        .getAllByRole("group")
        .map((group) => group.textContent),
    ).toEqual(["앱채널", "관리기록위험 구역"]);
    // happy-dom puts every section at the top, so the last one counts as read.
    expect(current()).toEqual(["위험 구역"]);
  });

  test("폰에서는 구역이 접힌 막대(44)와 여백 16 아래에 서도록 scroll-margin을 덮는다", () => {
    renderPage();
    const root = document.querySelector(
      "[data-slot=side-nav-layout]",
    ) as HTMLElement;
    expect(root.className.split(" ")).toContain(
      "max-xl:[&_[id][tabindex='-1']]:scroll-mt-15",
    );
  });

  test("제목 없는 그룹이 둘이어도 항목을 모두 그린다", () => {
    render(
      <SideNavSections
        aria-label="구역"
        closeLabel="닫기"
        groups={[
          {
            items: [
              { id: "a", label: "앱" },
              { id: "b", label: "채널" },
            ],
          },
          {
            items: [
              { id: "log", label: "기록" },
              { id: "c", label: "위험 구역" },
            ],
          },
        ]}
      >
        {["a", "b", "log", "c"].map((id) => (
          <section key={id} id={id} tabIndex={-1} />
        ))}
      </SideNavSections>,
    );
    expect(
      screen()
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["앱", "채널", "기록", "위험 구역"]);
  });

  test("구역이 넷보다 적으면 목록이 없고, 읽은 뒤 넷이 되어도 적던 것이 그대로 남는다", async () => {
    const page = (ids: readonly string[]) => (
      <SideNavSections
        aria-label="구역"
        closeLabel="닫기"
        groups={[{ items: ids.map((id) => ({ id, label: id })) }]}
      >
        <input aria-label="이름" />
        {ids.map((id) => (
          <section key={id} id={id} tabIndex={-1} />
        ))}
      </SideNavSections>
    );
    const { rerender } = render(page(["a", "b", "log"]));
    const listed = () => screen().queryByRole("navigation") !== null;
    expect(listed()).toBe(false);
    const field = screen().getByRole("textbox") as HTMLInputElement;
    await (await setupUser()).type(field, "결제");
    rerender(page(["a", "b", "log", "c"]));
    expect(listed()).toBe(true);
    expect(screen().getByRole("textbox") === field).toBe(true);
    expect(field.value).toBe("결제");
  });

  test("접힌 한 줄은 지금 구역의 이름을 보인다", async () => {
    await resizeViewport(390);
    renderPage();
    await scrollTo({ tops: { a: -500, b: 50, c: 700 } });
    expect(
      screen().getByRole("button", { name: "Slack 구역 채널" }).textContent,
    ).toBe("Slack 구역 채널");
  });

  test("지금 구역은 위에서 112px 안으로 지나간 마지막 구역이다", async () => {
    renderPage();
    await scrollTo({ tops: { a: -500, b: 50, c: 700 } });
    expect(current()).toEqual(["채널"]);
    await scrollTo({ tops: { a: -900, b: -400, c: 112 } });
    expect(current()).toEqual(["위험 구역"]);
    await scrollTo({ tops: { a: -900, b: -400, c: 113 } });
    expect(current()).toEqual(["채널"]);
  });

  test("화면이 낮으면 선이 화면 높이의 3분의 1로 올라온다", async () => {
    renderPage();
    await scrollTo({
      tops: { a: -10, b: 60, c: 400 },
      clientHeight: 150,
    });
    expect(current()).toEqual(["앱"]);
  });

  test("아무 구역도 지나가지 않았으면 첫 구역이다", async () => {
    renderPage();
    await scrollTo({ tops: { a: 200, b: 400, c: 600 } });
    expect(current()).toEqual(["앱"]);
  });

  test("바닥에 닿으면 높이가 모자란 마지막 구역이 지금 구역이다", async () => {
    renderPage();
    await scrollTo({
      tops: { a: -900, b: -400, c: 800 },
      scrollY: 1000,
      clientHeight: 900,
      scrollHeight: 1900,
    });
    expect(current()).toEqual(["위험 구역"]);
  });

  test("스크롤하지 않은 쪽은 바닥 규칙을 쓰지 않는다", async () => {
    renderPage();
    await scrollTo({
      tops: { a: 0, b: 300, c: 600 },
      scrollY: 0,
      clientHeight: 900,
      scrollHeight: 900,
    });
    expect(current()).toEqual(["앱"]);
  });

  test("숨은 구역은 재지 않고, 모두 숨으면 지금 값을 지킨다", async () => {
    renderPage();
    await scrollTo({
      tops: { a: -100, b: -50, c: -10 },
      hidden: ["c"],
    });
    expect(current()).toEqual(["채널"]);
    await scrollTo({
      tops: { a: 500, b: 600, c: 700 },
      hidden: ["a", "b", "c"],
    });
    expect(current()).toEqual(["채널"]);
  });

  test("링크는 해시를 건드리지 않고 구역으로 부드럽게 스크롤하며 포커스를 옮긴다", async () => {
    const restore = stubPrefersReducedMotion(false);
    try {
      renderPage();
      const user = await setupUser();
      const target = document.getElementById("c") as HTMLElement;
      const scroll = mock((_options: unknown) => {});
      target.scrollIntoView = scroll;
      await user.click(screen().getByRole("link", { name: "위험 구역" }));
      expect(scroll.mock.calls).toEqual([
        [{ block: "start", behavior: "smooth" }],
      ]);
      expect(document.activeElement === target).toBe(true);
      expect(window.location.hash).toBe("");
      expect(current()).toEqual(["위험 구역"]);
    } finally {
      restore();
    }
  });

  test("움직임 줄이기에서는 바로 이동한다", async () => {
    const restore = stubPrefersReducedMotion(true);
    try {
      renderPage();
      const user = await setupUser();
      const scroll = mock((_options: unknown) => {});
      (document.getElementById("b") as HTMLElement).scrollIntoView = scroll;
      await user.click(screen().getByRole("link", { name: "채널" }));
      expect(scroll.mock.calls).toEqual([
        [{ block: "start", behavior: "auto" }],
      ]);
    } finally {
      restore();
    }
  });

  test("고른 구역은 사용자가 직접 스크롤하기 전까지 지금 구역으로 남는다", async () => {
    renderPage();
    const user = await setupUser();
    await user.click(screen().getByRole("link", { name: "위험 구역" }));
    await scrollTo({ tops: { a: 0, b: 400, c: 900 } });
    expect(current()).toEqual(["위험 구역"]);
    await act(async () => {
      fireEvent.wheel(window);
    });
    await scrollTo({ tops: { a: 0, b: 400, c: 900 } });
    expect(current()).toEqual(["앱"]);
  });

  test("접힌 목록의 시트에서 링크를 고르면 닫히고 포커스는 구역으로 간다", async () => {
    await resizeViewport(390);
    renderPage();
    const user = await setupUser();
    const toggle = screen().getByRole("button", { name: /^Slack 구역/ });
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen().getByRole("button", { name: "구역 닫기" })).not.toBeNull();
    await user.click(screen().getByRole("link", { name: "채널" }));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // The sheet gives focus back a tick after it closes: not over the section.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(document.activeElement === document.getElementById("b")).toBe(true);
    expect(toggle.textContent).toBe("Slack 구역 채널");
  });
});
