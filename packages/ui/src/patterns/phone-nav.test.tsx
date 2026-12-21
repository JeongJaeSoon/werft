import { describe, expect, test } from "bun:test";
import { Bot, ChevronLeft, Inbox, LogOut, SquarePen } from "lucide-react";
import type { ComponentProps, JSX } from "react";

import { setupDom } from "../test-support/dom.ts";

const { render, within } = await setupDom();
const {
  PhoneHeader,
  PhoneHeaderButton,
  PhoneMenu,
  PhoneMenuRow,
  PhoneMenuTile,
  PhoneTab,
  PhoneTabBar,
} = await import("./phone-nav.tsx");

// Stands in for a router link: `to` becomes href.
function RouterLink({
  to,
  ...props
}: Omit<ComponentProps<"a">, "href"> & { readonly to: string }): JSX.Element {
  return <a href={to} {...props} />;
}

const classes = (element: Element | null) =>
  (element?.getAttribute("class") ?? "").split(" ");

describe("PhoneHeader", () => {
  test("a 48px line on top, gone from md, with the way back, the title and the action in that order", () => {
    const screen = render(
      <PhoneHeader
        back={
          <PhoneHeaderButton asChild={true} aria-label="뒤로">
            <RouterLink to="/more">
              <ChevronLeft aria-hidden="true" />
            </RouterLink>
          </PhoneHeaderButton>
        }
        title="세션 관리"
        actions={
          <PhoneHeaderButton aria-label="새 대화" title="새 대화">
            <SquarePen aria-hidden="true" />
          </PhoneHeaderButton>
        }
      />,
    );
    const header = screen.getByRole("banner");
    expect(classes(header)).toContain(
      "h-(--werft-layout-mobile-header-height)",
    );
    expect(classes(header)).toContain("md:hidden");
    expect(classes(header)).toContain("sticky");
    const back = screen.getByRole("link", { name: "뒤로" });
    expect(back.getAttribute("href")).toBe("/more");
    const action = screen.getByRole("button", { name: "새 대화" });
    expect(action.getAttribute("type")).toBe("button");
    expect(header.textContent).toBe("세션 관리");
    const order = Array.from(
      header.querySelectorAll('a, button, [data-slot="phone-header-title"]'),
    ).map(
      (element) => element.getAttribute("aria-label") ?? element.textContent,
    );
    expect(order).toEqual(["뒤로", "세션 관리", "새 대화"]);
  });

  test("an icon button is 36px with a 20px icon", () => {
    const screen = render(
      <PhoneHeaderButton aria-label="새 대화">
        <SquarePen aria-hidden="true" />
      </PhoneHeaderButton>,
    );
    const button = screen.getByRole("button", { name: "새 대화" });
    expect(classes(button)).toContain("size-9");
    expect(classes(button)).toContain("[&>svg]:size-5");
  });
});

describe("PhoneTabBar", () => {
  function Bar({ count }: { readonly count?: number }) {
    return (
      <PhoneTabBar aria-label="탭 메뉴">
        <PhoneTab
          asChild={true}
          icon={<Inbox aria-hidden="true" />}
          count={count}
          countLabel={`답할 요청 ${count}개`}
          countTone="attention"
          current={true}
        >
          <RouterLink to="/inbox">수신함</RouterLink>
        </PhoneTab>
        <PhoneTab href="/dm" icon={<Bot aria-hidden="true" />}>
          에이전트
        </PhoneTab>
      </PhoneTabBar>
    );
  }

  test("a 56px line fixed to the foot, gone from md, its tabs sharing the width", () => {
    const screen = render(<Bar count={5} />);
    const bar = screen.getByRole("navigation", { name: "탭 메뉴" });
    for (const name of [
      "h-(--werft-layout-mobile-tabbar-height)",
      "fixed",
      "bottom-0",
      "md:hidden",
      "auto-cols-fr",
      "grid-flow-col",
    ]) {
      expect(classes(bar)).toContain(name);
    }
  });

  test("a tab's name starts with its words, then the count; the icon is drawn above", () => {
    const screen = render(<Bar count={5} />);
    const inbox = screen.getByRole("link", { name: "수신함 답할 요청 5개" });
    expect(inbox.getAttribute("href")).toBe("/inbox");
    expect(inbox.getAttribute("aria-current")).toBe("page");
    const [words, icon] = Array.from(inbox.children);
    expect(words?.textContent).toBe("수신함");
    expect(classes(words ?? null)).toContain("order-2");
    expect(classes(icon ?? null)).toContain("order-1");
    // The pill on the icon is the figure alone and hidden; the label says it.
    const pill = inbox.querySelector('[data-slot="item-count"]');
    expect(pill?.textContent).toBe("5");
    expect(pill?.getAttribute("aria-hidden")).toBe("true");
    expect(pill?.getAttribute("data-tone")).toBe("attention");
    expect(icon?.contains(pill ?? null)).toBe(true);
  });

  test("the pill on a tab's icon is the prototype's 16px: 4px sides, not the folded sidebar's 14px", () => {
    const screen = render(<Bar count={5} />);
    const pill = screen
      .getByRole("link", { name: "수신함 답할 요청 5개" })
      .querySelector('[data-slot="item-count"]');
    for (const name of ["h-4", "min-w-4", "px-1"]) {
      expect(classes(pill ?? null)).toContain(name);
    }
    for (const name of ["h-3.5", "min-w-3.5", "px-0.75"]) {
      expect(classes(pill ?? null)).not.toContain(name);
    }
  });

  test("no count draws no pill and adds nothing to the name", () => {
    const screen = render(<Bar count={0} />);
    const inbox = screen.getByRole("link", { name: "수신함" });
    expect(inbox.querySelector('[data-slot="item-count"]')).toBeNull();
  });

  test("only the current tab is marked", () => {
    const screen = render(<Bar count={5} />);
    const agents = screen.getByRole("link", { name: "에이전트" });
    expect(agents.getAttribute("aria-current")).toBeNull();
    expect(agents.getAttribute("href")).toBe("/dm");
  });

  test("asChild without an element child throws rather than draw a dead tab", () => {
    expect(() =>
      render(
        <PhoneTab asChild={true} icon={<Inbox aria-hidden="true" />}>
          수신함
        </PhoneTab>,
      ),
    ).toThrow("PhoneTab asChild needs a single element child");
  });
});

describe("PhoneMenu", () => {
  test("a link row: tile, title, line under it, end and chevron; the link's own words give way", () => {
    const screen = render(
      <PhoneMenu>
        <li>
          <PhoneMenuRow
            asChild={true}
            lead={<PhoneMenuTile icon={<Bot />} />}
            title="에이전트"
            description="설정, 권한, 루틴"
            end={<span>3</span>}
            chevron={true}
          >
            <RouterLink to="/agents">ignored</RouterLink>
          </PhoneMenuRow>
        </li>
      </PhoneMenu>,
    );
    const list = screen.getByRole("list");
    const link = within(list).getByRole("link");
    expect(link.getAttribute("href")).toBe("/agents");
    expect(link.textContent).toBe("에이전트설정, 권한, 루틴3");
    expect(link.querySelector('[data-slot="phone-menu-tile"]')).not.toBeNull();
    expect(
      link
        .querySelector('[data-slot="phone-menu-tile"]')
        ?.getAttribute("aria-hidden"),
    ).toBe("true");
    expect(link.querySelectorAll("svg")).toHaveLength(2);
    expect(classes(link)).toContain("min-h-(--werft-row-min-height)");
    expect(classes(link)).toContain("hover:bg-hover");
  });

  test("a button row keeps its own type and handler, with no chevron", () => {
    let pressed = 0;
    const screen = render(
      <PhoneMenuRow
        asChild={true}
        lead={<PhoneMenuTile icon={<LogOut />} />}
        title="로그아웃"
      >
        <button
          type="button"
          onClick={() => {
            pressed += 1;
          }}
        >
          ignored
        </button>
      </PhoneMenuRow>,
    );
    const button = screen.getByRole("button", { name: "로그아웃" });
    button.click();
    expect(pressed).toBe(1);
    expect(button.querySelectorAll("svg")).toHaveLength(1);
  });

  test("a row without asChild is plain text, no hover", () => {
    const { container } = render(
      <PhoneMenuRow lead={<span />} title="정서윤" />,
    );
    const row = container.querySelector('[data-slot="phone-menu-row"]');
    expect(row?.tagName).toBe("DIV");
    expect(classes(row)).not.toContain("hover:bg-hover");
  });
});
