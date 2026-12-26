import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ComponentProps, JSX } from "react";

import {
  resizeViewport,
  setupDom,
  setupUser,
  setViewport,
} from "../test-support/dom.ts";

const { render, act } = await setupDom();
const { SideNav, SideNavGroup, SideNavLayout, SideNavLink } = await import(
  "./side-nav.tsx"
);

afterEach(() => setViewport({ width: 1440, height: 900 }));

// Stands in for a router link: `to` becomes href.
function RouterLink({
  to,
  ...props
}: Omit<ComponentProps<"a">, "href"> & { readonly to: string }): JSX.Element {
  return <a href={to} {...props} />;
}

function settings(onPick?: () => void) {
  return (
    <SideNavLayout
      nav={
        <SideNav
          aria-label="설정"
          closeLabel="닫기"
          current="Slack 앱"
          onPick={onPick}
        >
          <SideNavGroup label="워크스페이스">
            <SideNavLink href="/settings/workspace">일반</SideNavLink>
            <SideNavLink href="/settings/workspace/integrations/slack" current>
              Slack 앱
            </SideNavLink>
          </SideNavGroup>
          <SideNavGroup label="내 설정">
            <SideNavLink asChild>
              <RouterLink to="/settings/linked-accounts">
                내 계정 연결
              </RouterLink>
            </SideNavLink>
          </SideNavGroup>
        </SideNav>
      }
    >
      <h1>Slack 앱</h1>
    </SideNavLayout>
  );
}

/** Phone width from the first paint: the list is folded behind its bar. */
async function phone(node: JSX.Element) {
  await resizeViewport(390);
  return render(node);
}

/** Radix gives focus back a tick after the sheet closes. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

describe("SideNav, from 768px", () => {
  test("이름 있는 nav 안에 제목으로 묶인 링크 그룹이 있고 접는 단추는 768부터 감춘다", () => {
    const { getByRole, getAllByRole } = render(settings());
    const nav = getByRole("navigation", { name: "설정" });
    expect(nav.tagName).toBe("NAV");
    const groups = getAllByRole("group");
    expect(
      groups.map(
        (group) =>
          group.getAttribute("aria-labelledby") &&
          document.getElementById(group.getAttribute("aria-labelledby") ?? "")
            ?.textContent,
      ),
    ).toEqual(["워크스페이스", "내 설정"]);
    expect(getAllByRole("link")).toHaveLength(3);
    expect(getByRole("button").className.split(" ")).toContain("md:hidden");
  });

  test("그룹 제목은 링크 글자색과 다른 subtle 색으로 링크와 구분된다", () => {
    const { getByText, getByRole } = render(settings());
    const heading = getByText("워크스페이스").className.split(" ");
    expect(heading).toContain("text-caption");
    expect(heading).toContain("text-subtle-foreground");
    const link = getByRole("link", { name: "일반" }).className.split(" ");
    expect(link).toContain("text-muted-foreground");
    expect(link).not.toContain("text-subtle-foreground");
    // Items 2px apart; a heading has 12px above and 4px below, 10px in.
    expect(heading).toContain("pt-3");
    // 12px type on a 16px line, so the list is not 2px taller per heading.
    expect(heading).toContain("leading-4");
    expect(heading).toContain("pb-1");
    expect(heading).toContain("px-2.5");
    const list = getByRole("navigation", { name: "설정" }).querySelector(
      "[data-slot=side-nav-list]",
    );
    expect(list?.className.split(" ")).toContain("gap-0.5");
  });

  test("768부터 목차 폭은 토큰이고 따라오며, 목록은 화면 높이에서 32를 뺀 만큼까지 스크롤한다", () => {
    const { getByRole } = render(settings());
    const nav = getByRole("navigation", { name: "설정" });
    expect(nav.className.split(" ")).toEqual(
      expect.arrayContaining([
        "sticky",
        "md:top-4",
        "md:w-[var(--werft-layout-toc-width)]",
        "md:flex-none",
        "md:self-start",
        "md:border-0",
        "md:bg-transparent",
        "md:px-0",
        "md:mx-0",
      ]),
    );
    expect(
      nav.querySelector("[data-slot=side-nav-list]")?.className.split(" "),
    ).toEqual(
      expect.arrayContaining([
        "max-md:hidden",
        "md:max-h-[calc(100dvh-2rem)]",
        "md:overflow-y-auto",
      ]),
    );
  });

  test("목록 줄은 안쪽 10에 지금 줄만 굵기 500에 고른 색이고, 테두리는 줄 안쪽으로 그린다", () => {
    const { getByRole } = render(settings());
    const here = getByRole("link", { name: "Slack 앱" }).className.split(" ");
    expect(here).toContain("font-medium");
    expect(here).toContain("bg-sidebar-selected");
    expect(here).toContain("text-sidebar-selected-text");
    const other = getByRole("link", { name: "일반" }).className.split(" ");
    expect(other).toContain("font-normal");
    expect(other).not.toContain("font-medium");
    expect(other).toContain("px-2.5");
    // No 1px border: it would push the text 1px in from the 10px padding.
    expect(other).toContain("border-0");
    expect(other).not.toContain("bg-sidebar-selected");
  });

  test("목록이 스크롤해도 줄 밖 포커스 테두리(굵기 2, 간격 2)가 잘리지 않게 사방 4px 여백을 두고 글자는 왼쪽 끝에 맞춘다", () => {
    const { getByRole } = render(settings());
    const list = getByRole("navigation", { name: "설정" }).querySelector(
      "[data-slot=side-nav-list]",
    );
    expect(list?.className.split(" ")).toEqual(
      expect.arrayContaining([
        "md:overflow-y-auto",
        "md:p-1",
        "md:-my-1",
        "md:-mr-1",
        // Further left by the row's own 10, so the words start on the edge.
        "md:-ml-3.5",
      ]),
    );
  });

  test("current는 aria-current를 page로, location은 location으로 둔다", () => {
    const { getByRole } = render(
      <SideNav aria-label="Slack" closeLabel="닫기">
        <SideNavGroup>
          <SideNavLink href="#app" current="location">
            앱
          </SideNavLink>
          <SideNavLink href="#channels">채널</SideNavLink>
          <SideNavLink href="/x" current="page">
            페이지
          </SideNavLink>
        </SideNavGroup>
      </SideNav>,
    );
    expect(getByRole("link", { name: "앱" }).getAttribute("aria-current")).toBe(
      "location",
    );
    expect(
      getByRole("link", { name: "채널" }).getAttribute("aria-current"),
    ).toBeNull();
    expect(
      getByRole("link", { name: "페이지" }).getAttribute("aria-current"),
    ).toBe("page");
    // A group with no heading is not labelled by an empty element.
    expect(getByRole("group").getAttribute("aria-labelledby")).toBeNull();
  });

  test("asChild는 넘긴 링크를 그 자리에 그리고 href를 지킨다", () => {
    const { getByRole } = render(settings());
    const link = getByRole("link", { name: "내 계정 연결" });
    expect(link.getAttribute("href")).toBe("/settings/linked-accounts");
    expect(link.querySelector("a")).toBeNull();
    expect(link.getAttribute("data-slot")).not.toBeNull();
  });

  test("asChild에서 SideNavLink와 자식 링크의 onClick이 둘 다 돌고 class도 둘 다 남는다", async () => {
    const user = await setupUser();
    const calls: string[] = [];
    const { getByRole } = render(
      <SideNav aria-label="설정" closeLabel="닫기">
        <SideNavGroup>
          <SideNavLink
            asChild
            className="outer"
            onClick={() => calls.push("outer")}
          >
            <RouterLink
              to="/x"
              className="inner"
              onClick={(event) => {
                event.preventDefault();
                calls.push("inner");
              }}
            >
              일반
            </RouterLink>
          </SideNavLink>
        </SideNavGroup>
      </SideNav>,
    );
    const link = getByRole("link", { name: "일반" });
    await user.click(link);
    expect(calls.sort()).toEqual(["inner", "outer"]);
    expect(link.classList.contains("inner")).toBe(true);
    expect(link.classList.contains("outer")).toBe(true);
  });

  test("옆에 선 목록에서 고르면 onPick을 부르지 않는다", async () => {
    const user = await setupUser();
    const onPick = mock(() => {});
    const { getByRole } = render(settings(onPick));
    const link = getByRole("link", { name: "일반" });
    link.addEventListener("click", (event) => event.preventDefault());
    await user.click(link);
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe("SideNav, below 768px", () => {
  test("접힌 한 줄은 높이 40에 이름은 작은 흐린 글자, 지금 항목은 굵기 500이고 목록은 감춘다", async () => {
    const { getByRole } = await phone(settings());
    const nav = getByRole("navigation", { name: "설정" });
    expect(nav.className.split(" ")).toEqual(
      expect.arrayContaining(["sticky", "top-0", "border-b", "-mx-4", "px-4"]),
    );
    const toggle = getByRole("button", { name: /^설정 Slack 앱/ });
    // 40 with the bar's 1px bottom border inside it.
    expect(toggle.className.split(" ")).toContain(
      "h-[calc(var(--spacing)*10-1px)]",
    );
    const [name, here] = Array.from(toggle.querySelectorAll("span"));
    expect(name?.textContent).toBe("설정");
    expect(name?.className.split(" ")).toContain("text-subtle-foreground");
    expect(name?.className.split(" ")).toContain("leading-5");
    expect(here?.textContent).toBe("Slack 앱");
    expect(here?.className.split(" ")).toContain("font-medium");
    expect(here?.className.split(" ")).toContain("leading-5");
    // Hidden below 768 by CSS; the links are not drawn twice.
    expect(
      nav.querySelector("[data-slot=side-nav-list]")?.className.split(" "),
    ).toContain("max-md:hidden");
  });

  test("열어 둔 시트는 767에서는 남고 768에 닿으면 닫히며, 다시 좁혀도 닫힌 채다", async () => {
    // happy-dom does not tell a list made after its first change again, so
    // the width is stated outright.
    const original = window.matchMedia;
    let width = 390;
    const listeners = new Set<() => void>();
    window.matchMedia = ((query: string) => ({
      matches: query === "(min-width: 48rem)" && width >= 768,
      media: query,
      addEventListener: (_: string, listener: () => void) =>
        listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) =>
        listeners.delete(listener),
    })) as unknown as typeof window.matchMedia;
    const resize = (next: number) =>
      act(async () => {
        width = next;
        for (const listener of listeners) listener();
      });
    try {
      const user = await setupUser();
      const { getByRole, queryByRole } = render(settings());
      const toggle = getByRole("button", { name: /^설정/ });
      await user.click(toggle);
      await resize(767);
      expect(queryByRole("dialog")).not.toBeNull();
      await resize(768);
      expect(queryByRole("dialog")).toBeNull();
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      await resize(767);
      expect(queryByRole("dialog")).toBeNull();
    } finally {
      window.matchMedia = original;
    }
  });

  test("누르면 아래 시트가 이름과 닫기 단추와 링크를 들고 열린다", async () => {
    const user = await setupUser();
    const { getByRole, getAllByRole } = await phone(settings());
    const toggle = getByRole("button", { name: /^설정 Slack 앱/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const sheet = getByRole("dialog", { name: "설정" });
    expect(sheet.getAttribute("data-side")).toBe("bottom");
    // One copy of the links: the sheet holds them while it is up.
    expect(document.querySelectorAll("[data-slot=side-nav-list]")).toHaveLength(
      1,
    );
    expect(
      sheet.querySelector("[data-slot=side-nav-list]")?.className.split(" "),
    ).not.toContain("max-md:hidden");
    // The rows keep their 2px gap in the sheet.
    expect(
      sheet.querySelector("[data-slot=side-nav-list]")?.className.split(" "),
    ).toEqual(["flex", "flex-col", "gap-0.5"]);
    // The prototype's sheet rows are 40px tall.
    expect(sheet.className.split(" ")).toContain(
      "[&_[data-slot=side-nav-link]]:h-10",
    );
    expect(getByRole("button", { name: "닫기" })).not.toBeNull();
    expect(
      getAllByRole("link").map((link) => link.getAttribute("href")),
    ).toEqual([
      "/settings/workspace",
      "/settings/workspace/integrations/slack",
      "/settings/linked-accounts",
    ]);
  });

  test("닫기 단추를 누르면 닫히고 포커스는 막대 단추로 돌아온다", async () => {
    const user = await setupUser();
    const { getByRole, queryByRole } = await phone(settings());
    const toggle = getByRole("button", { name: /^설정 Slack 앱/ });
    await user.click(toggle);
    await user.click(getByRole("button", { name: "닫기" }));
    await settle();
    expect(queryByRole("dialog")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement === toggle).toBe(true);
  });

  test("Esc를 누르면 닫히고 포커스는 막대 단추로 돌아오며, 페이지의 바깥 핸들러는 그 Esc를 보지 못한다", async () => {
    const user = await setupUser();
    const outer = mock(() => {});
    const { getByRole, queryByRole } = await phone(
      // biome-ignore lint/a11y/noStaticElementInteractions: stands in for a page-level Escape handler
      <div onKeyDown={outer}>{settings()}</div>,
    );
    const toggle = getByRole("button", { name: /^설정/ });
    await user.click(toggle);
    getByRole("link", { name: "일반" }).focus();
    await user.keyboard("{Escape}");
    await settle();
    expect(queryByRole("dialog")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement === toggle).toBe(true);
    expect(outer).not.toHaveBeenCalled();
  });

  test("다른 키는 페이지의 바깥 핸들러에 그대로 올라간다", async () => {
    const user = await setupUser();
    const outer = mock(() => {});
    const { getByRole } = await phone(
      // biome-ignore lint/a11y/noStaticElementInteractions: stands in for a page-level key handler
      <div onKeyDown={outer}>{settings()}</div>,
    );
    await user.click(getByRole("button", { name: /^설정/ }));
    getByRole("link", { name: "일반" }).focus();
    await user.keyboard("{ArrowDown}");
    expect(outer).toHaveBeenCalledTimes(1);
  });

  test("시트에서 링크를 고르면 닫히고, 링크의 onClick 뒤에 onPick을 부른다", async () => {
    const user = await setupUser();
    const order: string[] = [];
    const onClick = mock((event: { preventDefault(): void }) => {
      event.preventDefault();
      order.push("link");
    });
    const onPick = mock(() => order.push("pick"));
    const { getByRole, queryByRole } = await phone(
      <SideNav aria-label="Slack" closeLabel="닫기" onPick={onPick}>
        <SideNavGroup>
          <SideNavLink href="#app" onClick={onClick}>
            앱
          </SideNavLink>
        </SideNavGroup>
      </SideNav>,
    );
    const toggle = getByRole("button", { name: /^Slack/ });
    await user.click(toggle);
    await user.click(getByRole("link", { name: "앱" }));
    expect(order).toEqual(["link", "pick"]);
    expect(queryByRole("dialog")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await settle();
    // Without a move by onPick, focus would have gone with the closed link.
    expect(document.activeElement === toggle).toBe(true);
  });

  test("onPick이 옮긴 포커스를 시트가 닫힌 뒤 Radix가 다시 막대 단추로 되돌리지 않는다", async () => {
    const user = await setupUser();
    let target: HTMLElement | null = null;
    const { getByRole } = await phone(
      <>
        <SideNav
          aria-label="Slack"
          closeLabel="닫기"
          onPick={() => target?.focus()}
        >
          <SideNavGroup>
            <SideNavLink href="#app" onClick={(e) => e.preventDefault()}>
              앱
            </SideNavLink>
          </SideNavGroup>
        </SideNav>
        <section
          tabIndex={-1}
          ref={(element) => {
            target = element;
          }}
        >
          앱 본문
        </section>
      </>,
    );
    await user.click(getByRole("button", { name: /^Slack/ }));
    await user.click(getByRole("link", { name: "앱" }));
    await settle();
    expect(document.activeElement === target).toBe(true);
  });

  test("링크를 고른 일은 한 번만 쳐서, 시트를 다시 열었다 닫기 단추로 닫으면 포커스는 막대 단추로 돌아온다", async () => {
    const user = await setupUser();
    let target: HTMLElement | null = null;
    const { getByRole } = await phone(
      <>
        <SideNav
          aria-label="Slack"
          closeLabel="닫기"
          onPick={() => target?.focus()}
        >
          <SideNavGroup>
            <SideNavLink href="#app" onClick={(e) => e.preventDefault()}>
              앱
            </SideNavLink>
          </SideNavGroup>
        </SideNav>
        <section
          tabIndex={-1}
          ref={(element) => {
            target = element;
          }}
        >
          앱 본문
        </section>
      </>,
    );
    const toggle = getByRole("button", { name: /^Slack/ });
    await user.click(toggle);
    await user.click(getByRole("link", { name: "앱" }));
    await settle();
    expect(document.activeElement === target).toBe(true);
    await user.click(toggle);
    await user.click(getByRole("button", { name: "닫기" }));
    await settle();
    expect(document.activeElement === toggle).toBe(true);
  });

  test("링크의 onClick은 시트가 열린 채 돌고, 그 뒤 닫히며 버튼으로 돌아가는 포커스는 스크롤하지 않는다", async () => {
    const user = await setupUser();
    const seen: (string | null)[] = [];
    const { getByRole } = await phone(
      <SideNav aria-label="Slack" closeLabel="닫기">
        <SideNavGroup>
          <SideNavLink
            href="#app"
            onClick={(event) => {
              event.preventDefault();
              seen.push(toggle.getAttribute("aria-expanded"));
            }}
          >
            앱
          </SideNavLink>
        </SideNavGroup>
      </SideNav>,
    );
    const toggle = getByRole("button", { name: /^Slack/ });
    const focus = mock(toggle.focus.bind(toggle));
    toggle.focus = focus;
    await user.click(toggle);
    await user.click(getByRole("link", { name: "앱" }));
    // A closed link no longer hears the click, so the sheet closes after it.
    expect(seen).toEqual(["true"]);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(focus.mock.calls.at(-1)).toEqual([{ preventScroll: true }]);
  });

  test("그룹 제목을 눌러서는 시트가 닫히지 않고 onPick도 부르지 않는다", async () => {
    const user = await setupUser();
    const onPick = mock(() => {});
    const { getByRole, getByText } = await phone(settings(onPick));
    await user.click(getByRole("button", { name: /^설정/ }));
    await user.click(getByText("워크스페이스"));
    expect(getByRole("dialog", { name: "설정" })).not.toBeNull();
    expect(onPick).not.toHaveBeenCalled();
  });

  test("링크가 click 전파를 막으면 시트는 열려 있고 onPick은 부르지 않는다", async () => {
    const user = await setupUser();
    const onPick = mock(() => {});
    const { getByRole } = await phone(
      <SideNav aria-label="Slack" closeLabel="닫기" onPick={onPick}>
        <SideNavGroup>
          <SideNavLink
            href="#app"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            앱
          </SideNavLink>
        </SideNavGroup>
      </SideNav>,
    );
    const toggle = getByRole("button", { name: /^Slack/ });
    await user.click(toggle);
    await user.click(getByRole("link", { name: "앱" }));
    await settle();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(onPick).not.toHaveBeenCalled();
  });
});
