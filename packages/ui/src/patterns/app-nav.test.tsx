import { describe, expect, mock, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Briefcase, Home, Inbox, List, Search, Settings } from "lucide-react";
import { type ComponentProps, type JSX, useState } from "react";

import { setupDom, setupUser } from "../test-support/dom.ts";

const { act, render } = await setupDom();
const {
  APP_NAV_BESIDE,
  APP_NAV_ROOMY,
  AppNav,
  AppNavFoot,
  AppNavGroup,
  AppNavHead,
  AppNavItem,
  AppNavKey,
  AppNavList,
  AppNavMore,
  AppNavSwitch,
  AppNavSwitchItem,
  AppNavTitle,
  useAppNavRows,
} = await import("./app-nav.tsx");

// Stands in for a router link: `to` becomes href.
function RouterLink({
  to,
  ...props
}: Omit<ComponentProps<"a">, "href"> & { readonly to: string }): JSX.Element {
  return <a href={to} {...props} />;
}

function Sidebar({
  collapsed = false,
  onCollapsedChange,
  onSide,
}: {
  readonly collapsed?: boolean;
  readonly onCollapsedChange?: ((collapsed: boolean) => void) | undefined;
  readonly onSide?: (side: string) => void;
}): JSX.Element {
  return (
    <AppNav collapsed={collapsed} onCollapsedChange={onCollapsedChange}>
      <AppNavHead
        mark="한"
        name="한빛랩"
        collapseLabel="사이드바 접기"
        expandLabel="사이드바 펼치기"
      />
      <AppNavSwitch
        aria-label="쪽"
        value="work"
        onValueChange={onSide ?? (() => {})}
      >
        <AppNavSwitchItem value="work" icon={<Briefcase aria-hidden="true" />}>
          업무
        </AppNavSwitchItem>
        <AppNavSwitchItem value="admin" icon={<Settings aria-hidden="true" />}>
          관리
        </AppNavSwitchItem>
      </AppNavSwitch>
      <AppNavItem
        variant="search"
        icon={<Search aria-hidden="true" />}
        end={<AppNavKey>⌘K</AppNavKey>}
      >
        검색
      </AppNavItem>
      <AppNavList aria-label="주 메뉴">
        <AppNavItem variant="filled">새 대화</AppNavItem>
        <AppNavItem icon={<Home aria-hidden="true" />} current asChild>
          <RouterLink to="/">홈</RouterLink>
        </AppNavItem>
        <AppNavItem
          icon={<Inbox aria-hidden="true" />}
          count="1,000+"
          countLabel="답변 대기 1,000건 이상"
          countTone="attention"
          asChild
        >
          <RouterLink to="/inbox">수신함</RouterLink>
        </AppNavItem>
        <AppNavGroup label="세션" only="open">
          <AppNavItem
            only="collapsed"
            icon={<List aria-hidden="true" />}
            count={8}
            asChild
          >
            <RouterLink to="/sessions">세션 모두 보기</RouterLink>
          </AppNavItem>
          <AppNavItem only="open" asChild>
            <RouterLink to="/sessions/1">결제 점검</RouterLink>
          </AppNavItem>
        </AppNavGroup>
      </AppNavList>
      <AppNavFoot>
        <AppNavItem variant="back" asChild>
          <RouterLink to="/">관리로 돌아가기</RouterLink>
        </AppNavItem>
      </AppNavFoot>
    </AppNav>
  );
}

function slots(container: HTMLElement, name: string): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(`[data-slot="${name}"]`),
  );
}

// Two lists under headings, each drawing the rows `useAppNavRows` gives and
// ending in its "N more" row.
function Lists({
  agents,
  sessions,
  collapsed = false,
}: {
  readonly agents: number;
  readonly sessions: number;
  readonly collapsed?: boolean;
}): JSX.Element {
  const { ref, shown } = useAppNavRows([agents, sessions]);
  const group = (label: string, to: string, total: number) => (
    <AppNavGroup
      label={label}
      only="open"
      action={<RouterLink to={to}>{`전체 ${total}`}</RouterLink>}
    >
      {Array.from({ length: Math.min(total, shown) }, (_, index) => {
        const path = `${to}/${index}`;
        return (
          <AppNavItem key={path} only="open" asChild>
            <RouterLink to={path}>{`${label} ${index + 1}`}</RouterLink>
          </AppNavItem>
        );
      })}
      <AppNavMore total={total} shown={shown}>
        {(more) => <RouterLink to={to}>{`${more}개 더 보기`}</RouterLink>}
      </AppNavMore>
    </AppNavGroup>
  );
  return (
    <AppNav collapsed={collapsed}>
      <AppNavList aria-label="주 메뉴" ref={ref}>
        {group("에이전트", "/agents", agents)}
        {group("세션", "/sessions", sessions)}
      </AppNavList>
    </AppNav>
  );
}

// Names of a group's links, heading's link first.
function linksOf(group: HTMLElement): string[] {
  return Array.from(group.querySelectorAll("a"), (link) => link.textContent);
}

/*
 * happy-dom lays nothing out, so the list gets a stand-in: it is `rows` rows
 * high and each row in it takes one. Rows are 32 high with 2 between them.
 * The sidebar, whose height is the window's, changes with it; `run` may
 * change it.
 */
function inRoom(
  start: number,
  run: (resize: (rows: number) => void) => void,
): void {
  let rows = start;
  const proto = HTMLElement.prototype;
  const kept = ["clientHeight", "scrollHeight"].map(
    (name) => [name, Object.getOwnPropertyDescriptor(proto, name)] as const,
  );
  const list = (element: HTMLElement) =>
    element.getAttribute("data-slot") === "app-nav-list";
  Object.defineProperty(proto, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return list(this) || this.getAttribute("data-slot") === "app-sidebar"
        ? rows * 34
        : 0;
    },
  });
  Object.defineProperty(proto, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return list(this)
        ? Math.max(rows, slots(this, "app-nav-item").length) * 34
        : 0;
    },
  });
  try {
    run((next) => {
      rows = next;
    });
  } finally {
    for (const [name, descriptor] of kept) {
      if (descriptor === undefined) Reflect.deleteProperty(proto, name);
      else Object.defineProperty(proto, name, descriptor);
    }
  }
}

describe("AppNav", () => {
  test("머리, 줄, 묶음 머리말에 대조가 읽는 이름이 달린다", () => {
    const { container } = render(<Sidebar />);
    expect(slots(container, "app-sidebar")).toHaveLength(1);
    expect(slots(container, "app-nav-head")).toHaveLength(1);
    expect(slots(container, "app-nav-group")).toHaveLength(1);
    // Search, the filled row, the links and the way back are all rows.
    expect(slots(container, "app-nav-item").map((row) => row.tagName)).toEqual([
      "BUTTON",
      "BUTTON",
      "A",
      "A",
      "A",
      "A",
      "A",
    ]);
  });

  test("줄 사이는 2이고 줄은 높이 32에 모서리 8이다", () => {
    const { getByRole } = render(<Sidebar />);
    const list = getByRole("navigation", { name: "주 메뉴" });
    expect(list.className.split(" ")).toContain("gap-0.5");
    const row = getByRole("link", { name: "홈" }).className.split(" ");
    for (const name of ["h-8", "rounded-control", "px-2", "font-normal"]) {
      expect(row).toContain(name);
    }
  });

  test("지금 쪽 줄만 aria-current가 page이고, 굵기와 바탕은 그 표시를 따른다", () => {
    const { getAllByRole, getByRole } = render(<Sidebar />);
    const current = getAllByRole("link").filter(
      (link) => link.getAttribute("aria-current") !== null,
    );
    expect(current.map((link) => link.textContent)).toEqual(["홈"]);
    expect(current[0]?.getAttribute("aria-current")).toBe("page");
    const row = getByRole("link", { name: "홈" }).className.split(" ");
    expect(row).toContain("aria-[current=page]:font-medium");
    expect(row).toContain("aria-[current=page]:bg-sidebar-selected");
  });

  test("asChild 줄은 넘겨받은 링크 하나이고, 그 주소와 글자를 그대로 쓴다", () => {
    const { getByRole } = render(<Sidebar />);
    const link = getByRole("link", { name: "홈" });
    expect(link.getAttribute("href")).toBe("/");
    expect(link.getAttribute("data-slot")).toBe("app-nav-item");
    expect(link.querySelector("a")).toBeNull();
    expect(link.querySelector("svg")).not.toBeNull();
  });

  test("배지의 수는 줄의 이름과 툴팁에 들어간다", () => {
    const { getByRole } = render(<Sidebar />);
    const inbox = getByRole("link", { name: "수신함 답변 대기 1,000건 이상" });
    expect(inbox.getAttribute("title")).toBe("수신함 · 1,000+");
    const badge = inbox.querySelector("[data-slot=item-count]");
    expect(badge?.textContent).toBe("1,000+");
    expect(badge?.getAttribute("data-tone")).toBe("attention");
  });

  test("머리의 워크스페이스 이름은 접어도 툴팁으로 읽힌다", () => {
    const { container } = render(<Sidebar collapsed />);
    const head = container.querySelector("[data-slot=app-nav-head]");
    expect(head?.querySelector('[title="한빛랩"]')).toBeTruthy();
  });

  test("접어도 줄의 이름이 읽히고, 배지는 아이콘 귀퉁이의 작은 꼴이 된다", () => {
    const { getByRole, container } = render(<Sidebar collapsed />);
    expect(
      slots(container, "app-sidebar")[0]?.getAttribute("data-collapsed"),
    ).toBe("true");
    // The words fade by opacity, so they stay in the link's name.
    const home = getByRole("link", { name: "홈" });
    expect(home.getAttribute("title")).toBe("홈");
    const words = home.querySelector("span");
    expect(words?.textContent).toBe("홈");
    expect(words?.className.split(" ")).toContain(
      "group-data-[collapsed=true]/app-nav:opacity-0",
    );
    const inbox = getByRole("link", { name: "수신함 답변 대기 1,000건 이상" });
    const badge = inbox.querySelector("[data-slot=item-count]");
    const classes = badge?.className.split(" ") ?? [];
    expect(classes).toContain("h-3.5");
    expect(classes).toContain("text-[length:var(--werft-text-3xs)]");
    expect(badge?.querySelector("svg")).toBeNull();
    expect(badge?.parentElement?.className.split(" ")).toContain(
      "group-data-[collapsed=true]/app-nav:absolute",
    );
    // A count with no tone is a grey pill on the icon, not bare figures.
    const all = getByRole("link", { name: "세션 모두 보기 8" });
    expect(
      all.querySelector("[data-slot=item-count]")?.className.split(" "),
    ).toContain("bg-(color:--werft-tone-neutral-bg)");
    // The switch keeps its words as names with only the icons shown.
    expect(getByRole("button", { name: "업무" }).getAttribute("title")).toBe(
      "업무",
    );
  });

  // The centre x (24) is measured in a browser; here, the two rules that put
  // it there. Folded, the rail's 1px border takes one of its 48, so the right
  // padding is 7 (a row 32 wide, its centre x24) and the 16px icons are on the
  // centre line as they are; the 24px avatar steps 4 left, and back at the
  // same pace as the words fade. No row, tile or button is moved by a length
  // worked out from the rail's width.
  test("접으면 오른쪽 안쪽이 7이 되어 칸 가운데가 24이고, 아바타만 왼쪽 4로 그 선에 선다", () => {
    const { getByRole, container } = render(
      <Sidebar collapsed onCollapsedChange={() => {}} />,
    );
    const rail = slots(container, "app-sidebar")[0]?.className.split(" ");
    expect(rail).toContain(
      "data-[collapsed=true]:pr-[calc(var(--werft-space-2)_-_1px)]",
    );
    expect(rail).toContain("p-2");
    // A phone's press layer is centred that way; it moves nothing one sees.
    expect(container.innerHTML).not.toMatch(/(?<!max-md:after:-)translate/);
    // The fold button's 28px box starts 2 before the tile's, so its 16px icon
    // is on the line too.
    expect(
      getByRole("button", { name: "사이드바 펼치기" }).className.split(" "),
    ).toContain("group-data-[collapsed=true]/app-nav:-ml-0.5");
    const row = getByRole("link", { name: "홈" }).className.split(" ");
    expect(row).toContain(
      "group-data-[collapsed=true]/app-nav:[&>[data-slot=avatar]]:-ml-1",
    );
    expect(row).toContain("[&>[data-slot=avatar]]:transition-[margin]");
    expect(row).toContain(
      "[&>[data-slot=avatar]]:duration-[var(--werft-motion-normal)]",
    );
  });

  // What the rules do in a browser (height 0, no focus) is measured there;
  // here, that each such row carries them.
  test("한 상태에만 있는 줄은 다른 상태에서 닫는 규칙(숨김, 높이 0, 줄 사이 되돌림)을 갖는다", () => {
    const { getByRole, container } = render(<Sidebar />);
    const open = getByRole("link", { name: "결제 점검" }).className.split(" ");
    for (const name of [
      "group-data-[collapsed=true]/app-nav:invisible",
      "group-data-[collapsed=true]/app-nav:h-0!",
      "group-data-[collapsed=true]/app-nav:-mt-0.5",
    ]) {
      expect(open).toContain(name);
    }
    const folded = getByRole("link", { name: "세션 모두 보기 8" });
    for (const name of [
      "group-data-[collapsed=false]/app-nav:invisible",
      "group-data-[collapsed=false]/app-nav:h-0",
      "group-data-[collapsed=false]/app-nav:-mt-0.5",
    ]) {
      expect(folded.className.split(" ")).toContain(name);
    }
    const heading = slots(container, "app-nav-group")[0];
    expect(heading?.className.split(" ")).toContain(
      "group-data-[collapsed=true]/app-nav:invisible",
    );
    // A row with no `only` never closes.
    expect(getByRole("link", { name: "홈" }).className).not.toContain(
      "invisible",
    );
  });

  test("묶음은 머리말로 이름 붙고, 머리말은 접는 단추가 아니다", () => {
    const { getByRole, container } = render(<Sidebar />);
    const group = getByRole("group", { name: "세션" });
    expect(group.querySelectorAll("a")).toHaveLength(2);
    const heading = slots(container, "app-nav-group")[0];
    expect(heading?.querySelector("button")).toBeNull();
    const classes = heading?.className.split(" ") ?? [];
    for (const name of ["h-11", "pt-6", "pb-1", "font-medium"]) {
      expect(classes).toContain(name);
    }
    expect(heading?.className).not.toContain("uppercase");
    expect(heading?.className).not.toContain("tracking-");
  });

  test("목록이 넘칠 때만 끝에 'N개 더 보기' 줄이 있고, N은 전체에서 보인 줄 수를 뺀 수이며 '전체 N'과 같은 곳으로 간다", () => {
    const { getByRole, unmount } = render(<Lists agents={4} sessions={8} />);
    // Four of four: no last row, and the heading's link stays.
    expect(linksOf(getByRole("group", { name: "에이전트" }))).toEqual([
      "전체 4",
      "에이전트 1",
      "에이전트 2",
      "에이전트 3",
      "에이전트 4",
    ]);
    const sessions = getByRole("group", { name: "세션" });
    expect(linksOf(sessions)).toEqual([
      "전체 8",
      "세션 1",
      "세션 2",
      "세션 3",
      "세션 4",
      "세션 5",
      "세션 6",
      "2개 더 보기",
    ]);
    expect(
      getByRole("link", { name: "2개 더 보기" }).getAttribute("href"),
    ).toBe("/sessions");
    expect(getByRole("link", { name: "전체 8" }).getAttribute("href")).toBe(
      "/sessions",
    );
    unmount();
    // Six of six fit exactly.
    const exact = render(<Lists agents={0} sessions={6} />);
    expect(exact.queryByRole("link", { name: /더 보기/ })).toBeNull();
  });

  test("'더 보기' 줄은 흐린 보통 굵기 글자이고, ⋯는 아바타 자리(24) 가운데에 서며, 접으면 닫힌다", () => {
    const { getByRole } = render(<Lists agents={4} sessions={8} />);
    const more = getByRole("link", { name: "2개 더 보기" });
    const classes = more.className.split(" ");
    for (const name of [
      "h-8",
      "font-normal",
      "text-muted-foreground",
      "tabular-nums",
      "group-data-[collapsed=true]/app-nav:invisible",
      "group-data-[collapsed=true]/app-nav:h-0!",
      "group-data-[collapsed=true]/app-nav:-mt-0.5",
    ]) {
      expect(classes).toContain(name);
    }
    expect(classes).not.toContain("font-medium");
    const lead = more.firstElementChild;
    expect(lead?.getAttribute("aria-hidden")).toBe("true");
    expect(lead?.className.split(" ")).toEqual([
      "grid",
      "size-6",
      "flex-none",
      "place-items-center",
    ]);
    expect(lead?.querySelector("svg")?.getAttribute("class")).toContain(
      "size-4",
    );
  });

  test("창이 낮으면 묶음마다 보이는 줄이 함께 줄어 끝 줄이 목록 안에 남고, 그만큼 N이 늘어난다", () => {
    const shown = (rows: number, agents: number, sessions: number) => {
      let names: string[][] = [];
      inRoom(rows, () => {
        const { getByRole, unmount } = render(
          <Lists agents={agents} sessions={sessions} />,
        );
        names = ["에이전트", "세션"].map((name) =>
          linksOf(getByRole("group", { name })).slice(1),
        );
        unmount();
      });
      return names;
    };
    // Room for six and a last row in each.
    expect(shown(14, 30, 128)).toEqual([
      [
        "에이전트 1",
        "에이전트 2",
        "에이전트 3",
        "에이전트 4",
        "에이전트 5",
        "에이전트 6",
        "24개 더 보기",
      ],
      [
        "세션 1",
        "세션 2",
        "세션 3",
        "세션 4",
        "세션 5",
        "세션 6",
        "122개 더 보기",
      ],
    ]);
    // Four rows less: each list draws two fewer and says two more.
    expect(shown(10, 30, 128)).toEqual([
      ["에이전트 1", "에이전트 2", "에이전트 3", "에이전트 4", "26개 더 보기"],
      ["세션 1", "세션 2", "세션 3", "세션 4", "124개 더 보기"],
    ]);
    // A list that fits under the lower number gets no last row.
    expect(shown(9, 4, 8)).toEqual([
      ["에이전트 1", "에이전트 2", "에이전트 3", "에이전트 4"],
      ["세션 1", "세션 2", "세션 3", "세션 4", "4개 더 보기"],
    ]);
  });

  test("창이 다시 높아지거나 목록이 짧아지면 보이는 줄이 다시 늘고, 접힌 동안은 줄이지 않는다", () => {
    const watchers: (() => void)[] = [];
    const real = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) {
        watchers.push(callback);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    } as unknown as typeof ResizeObserver;
    const drawn = (group: HTMLElement) => linksOf(group).slice(1);
    try {
      inRoom(10, (resize) => {
        const { getByRole, rerender, unmount } = render(
          <Lists agents={30} sessions={128} />,
        );
        const sessions = () => drawn(getByRole("group", { name: "세션" }));
        expect(sessions()).toEqual([
          "세션 1",
          "세션 2",
          "세션 3",
          "세션 4",
          "124개 더 보기",
        ]);
        // The window grows by four rows: six again in each list.
        resize(14);
        act(() => {
          for (const watcher of watchers) watcher();
        });
        expect(sessions()).toEqual([
          "세션 1",
          "세션 2",
          "세션 3",
          "세션 4",
          "세션 5",
          "세션 6",
          "122개 더 보기",
        ]);
        resize(10);
        act(() => {
          for (const watcher of watchers) watcher();
        });
        expect(sessions()).toHaveLength(5);
        // Fewer agents leave room for more sessions.
        rerender(<Lists agents={2} sessions={128} />);
        expect(sessions()).toEqual([
          "세션 1",
          "세션 2",
          "세션 3",
          "세션 4",
          "세션 5",
          "세션 6",
          "122개 더 보기",
        ]);
        unmount();
      });
      // Folded, the rows are closed up and are not counted against the room.
      inRoom(4, () => {
        const { getByRole } = render(
          <Lists agents={30} sessions={128} collapsed />,
        );
        expect(drawn(getByRole("group", { name: "세션" }))).toHaveLength(7);
      });
    } finally {
      globalThis.ResizeObserver = real;
    }
  });

  test("라우터 링크가 지금 쪽으로 표시해도 '더 보기' 줄은 흐린 보통 굵기 그대로다", () => {
    const { getByRole } = render(
      <AppNav>
        <AppNavMore total={8} shown={6}>
          {(more) => (
            <RouterLink to="/sessions" aria-current="page">
              {`${more}개 더 보기`}
            </RouterLink>
          )}
        </AppNavMore>
      </AppNav>,
    );
    const classes = getByRole("link", { name: "2개 더 보기" }).className.split(
      " ",
    );
    for (const name of [
      "aria-[current=page]:bg-transparent",
      "aria-[current=page]:font-normal",
      "aria-[current=page]:text-muted-foreground",
    ]) {
      expect(classes).toContain(name);
    }
    expect(classes).not.toContain("aria-[current=page]:font-medium");
    expect(classes).not.toContain("aria-[current=page]:bg-sidebar-selected");
  });

  test("접기 단추는 이름과 aria-expanded가 바뀌고, 누르면 알림이 한 번 온다", async () => {
    const changed = mock((_: boolean) => {});
    function Folding(): JSX.Element {
      const [collapsed, setCollapsed] = useState(false);
      return (
        <Sidebar
          collapsed={collapsed}
          onCollapsedChange={(next) => {
            changed(next);
            setCollapsed(next);
          }}
        />
      );
    }
    const { getByRole } = render(<Folding />);
    const user = await setupUser();
    const fold = getByRole("button", { name: "사이드바 접기" });
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    await user.click(fold);
    expect(changed.mock.calls).toEqual([[true]]);
    const unfold = getByRole("button", { name: "사이드바 펼치기" });
    expect(unfold.getAttribute("aria-expanded")).toBe("false");
    await user.click(unfold);
    expect(changed.mock.calls).toEqual([[true], [false]]);
  });

  test("알림을 받지 않으면 접기 단추를 그리지 않는다", () => {
    const { queryByRole } = render(<Sidebar collapsed />);
    expect(queryByRole("button", { name: "사이드바 펼치기" })).toBeNull();
    expect(queryByRole("button", { name: "사이드바 접기" })).toBeNull();
  });

  test("전환은 누른 쪽을 알리고 고른 쪽만 눌린 상태다", async () => {
    const picked = mock((_: string) => {});
    const { getByRole } = render(<Sidebar onSide={picked} />);
    expect(
      getByRole("button", { name: "업무" }).getAttribute("aria-pressed"),
    ).toBe("true");
    await (await setupUser()).click(getByRole("button", { name: "관리" }));
    expect(picked.mock.calls).toEqual([["admin"]]);
    // Two equal halves that cut long words instead of widening the sidebar.
    const half = getByRole("button", { name: "관리" });
    expect(half.className.split(" ")).toContain("min-w-0");
    expect(half.className.split(" ")).toContain("flex-1");
    expect(half.querySelector("span")?.className.split(" ")).toContain(
      "truncate",
    );
  });

  test("검색 줄의 키 표시는 이름에 들지 않고, 채운 줄과 돌아가기 줄은 제 꼴이다", () => {
    const { getByRole } = render(<Sidebar />);
    const search = getByRole("button", { name: "검색" });
    const key = search.querySelector("[data-slot=app-nav-key]");
    expect(key?.textContent).toBe("⌘K");
    expect(key?.getAttribute("aria-hidden")).toBe("true");
    expect(search.className.split(" ")).toContain("bg-sidebar-accent");
    const filled = getByRole("button", { name: "새 대화" }).className.split(
      " ",
    );
    for (const name of ["bg-primary", "font-medium", "mb-1"]) {
      expect(filled).toContain(name);
    }
    expect(
      getByRole("link", { name: "관리로 돌아가기" }).className.split(" "),
    ).toContain("text-muted-foreground");
  });

  test("asChild에 링크 하나가 없으면 갈 곳 없는 단추를 그리지 않고 던진다", () => {
    expect(() =>
      render(
        <AppNav>
          <AppNavItem asChild>홈</AppNavItem>
        </AppNav>,
      ),
    ).toThrow("AppNavItem asChild needs a single element child");
  });

  test("asChild 줄에서는 링크 자신의 속성이 이긴다", async () => {
    const onLink = mock(() => {});
    const onRow = mock(() => {});
    const { getByRole } = render(
      <AppNav>
        <AppNavItem
          asChild
          onClick={onRow}
          title="줄"
          aria-keyshortcuts="Meta+K"
        >
          <RouterLink
            to="/"
            title="링크"
            className="mine"
            onClick={(event) => {
              event.preventDefault();
              onLink();
            }}
          >
            홈
          </RouterLink>
        </AppNavItem>
      </AppNav>,
    );
    const link = getByRole("link", { name: "홈" });
    await (await setupUser()).click(link);
    expect(onLink.mock.calls).toHaveLength(1);
    expect(onRow.mock.calls).toHaveLength(0);
    expect(link.getAttribute("title")).toBe("링크");
    // What the link does not set comes from the row; class names add up.
    expect(link.getAttribute("aria-keyshortcuts")).toBe("Meta+K");
    expect(link.className.split(" ")).toContain("mine");
    expect(link.className.split(" ")).toContain("h-8");
  });

  test("툴팁은 글자가 여러 조각이어도 이어 붙이고, 글자가 아니면 준 title만 쓴다", () => {
    const count = 3;
    const { getByRole } = render(
      <AppNav>
        <AppNavItem asChild>
          <RouterLink to="/sessions">세션 ({count})</RouterLink>
        </AppNavItem>
        <AppNavItem asChild>
          <RouterLink to="/a">
            <em>강조</em>
          </RouterLink>
        </AppNavItem>
        <AppNavItem title="준 이름">
          <em>단추</em>
        </AppNavItem>
      </AppNav>,
    );
    expect(getByRole("link", { name: "세션 (3)" }).getAttribute("title")).toBe(
      "세션 (3)",
    );
    expect(
      getByRole("link", { name: "강조" }).getAttribute("title"),
    ).toBeNull();
    expect(getByRole("button", { name: "단추" }).getAttribute("title")).toBe(
      "준 이름",
    );
  });

  test("접은 배지는 짧은 수를 그려도 이름과 툴팁은 전체 수를 말한다", () => {
    const row = (
      <AppNavItem count="1,000+" countFolded="1k+" asChild>
        <RouterLink to="/sessions">세션 모두 보기</RouterLink>
      </AppNavItem>
    );
    const folded = render(<AppNav collapsed>{row}</AppNav>);
    const link = folded.getByRole("link", { name: "세션 모두 보기 1,000+" });
    expect(link.getAttribute("title")).toBe("세션 모두 보기 · 1,000+");
    const badge = link.querySelector("[data-slot=item-count]");
    expect(badge?.textContent).toBe("1k+");
    expect(badge?.getAttribute("aria-hidden")).toBe("true");
    folded.unmount();
    // Open, there is room for the whole count.
    const open = render(<AppNav>{row}</AppNav>);
    expect(
      open
        .getByRole("link", { name: "세션 모두 보기 1,000+" })
        .querySelector("[data-slot=item-count]")?.textContent,
    ).toBe("1,000+");
  });

  // The browser comparison measures where each lands; here, which rule each
  // badge carries.
  test("접은 목록 줄의 배지는 두 자리까지 빈 쪽으로 자라고 세 글자부터는 사이드바 끝 안쪽에 멈춘다", () => {
    const { getByRole } = render(
      <AppNav collapsed>
        <AppNavItem
          icon={<Inbox aria-hidden="true" />}
          count={5}
          countTone="attention"
          asChild
        >
          <RouterLink to="/inbox">수신함</RouterLink>
        </AppNavItem>
        <AppNavItem
          only="collapsed"
          icon={<List aria-hidden="true" />}
          count={30}
          asChild
        >
          <RouterLink to="/agents">에이전트 모두 보기</RouterLink>
        </AppNavItem>
        <AppNavItem
          only="collapsed"
          icon={<List aria-hidden="true" />}
          count={128}
          asChild
        >
          <RouterLink to="/sessions">세션 모두 보기</RouterLink>
        </AppNavItem>
        <AppNavItem
          only="collapsed"
          icon={<List aria-hidden="true" />}
          count="1,000+"
          countFolded="1k"
          asChild
        >
          <RouterLink to="/tasks">작업 모두 보기</RouterLink>
        </AppNavItem>
      </AppNav>,
    );
    const place = (name: string) =>
      getByRole("link", { name })
        .querySelector("[data-slot=item-count]")
        ?.parentElement?.className.split(" ") ?? [];
    const right = "group-data-[collapsed=true]/app-nav:right-0.5";
    const grow = "group-data-[collapsed=true]/app-nav:left-[calc(100%-1rem)]";
    const stop = "group-data-[collapsed=true]/app-nav:-right-1.5";
    // The inbox's badge keeps the icon's corner.
    expect(place("수신함 5")).toContain(right);
    expect(place("수신함 5")).not.toContain(grow);
    const two = place("에이전트 모두 보기 30");
    expect(two).toContain(grow);
    expect(two).not.toContain(stop);
    expect(two).not.toContain(right);
    const three = place("세션 모두 보기 128");
    expect(three).toContain(stop);
    expect(three).not.toContain(grow);
    // The figure drawn decides: "1k" is two letters.
    expect(place("작업 모두 보기 1,000+")).toContain(grow);
    // The row lets the badge out past its edge.
    expect(
      getByRole("link", { name: "세션 모두 보기 128" }).className.split(" "),
    ).toContain("group-data-[collapsed=true]/app-nav:overflow-visible");
  });

  test("접은 배지는 0이면 그리지 않고, 펼친 줄은 0도 그린다", () => {
    const row = (
      <AppNavItem
        count={0}
        countLabel="답변 대기 없음"
        countTone="attention"
        asChild
      >
        <RouterLink to="/inbox">수신함</RouterLink>
      </AppNavItem>
    );
    const folded = render(<AppNav collapsed>{row}</AppNav>);
    const link = folded.getByRole("link", { name: "수신함 답변 대기 없음" });
    expect(link.querySelector("[data-slot=item-count]")).toBeNull();
    folded.unmount();
    // With no words for it, the 0 is still in the name, as in the tooltip.
    const bare = render(
      <AppNav collapsed>
        <AppNavItem count={0} asChild>
          <RouterLink to="/inbox">수신함</RouterLink>
        </AppNavItem>
      </AppNav>,
    );
    const plain = bare.getByRole("link", { name: "수신함 0" });
    expect(plain.getAttribute("title")).toBe("수신함 · 0");
    expect(plain.querySelector("[data-slot=item-count]")).toBeNull();
    bare.unmount();
    // A tone with nothing to draw or say takes no room in the row.
    const waiting = render(
      <AppNav>
        <AppNavItem countTone="attention" asChild>
          <RouterLink to="/inbox">수신함</RouterLink>
        </AppNavItem>
      </AppNav>,
    );
    expect(
      waiting.getByRole("link", { name: "수신함" }).querySelectorAll("span"),
    ).toHaveLength(1);
    waiting.unmount();
    const open = render(<AppNav>{row}</AppNav>);
    expect(
      open
        .getByRole("link", { name: "수신함 답변 대기 없음" })
        .querySelector("[data-slot=item-count]")?.textContent,
    ).toBe("0");
  });

  test("고르지 않은 전환 칸은 보통 굵기의 흐린 글자이고 아이콘 선은 줄과 같다", () => {
    const { getByRole } = render(<Sidebar />);
    const off = getByRole("button", { name: "관리" }).className.split(" ");
    for (const name of [
      "font-normal",
      "text-muted-foreground",
      "aria-pressed:font-medium",
      "aria-pressed:text-foreground",
      "[&>svg]:stroke-[1.5]",
    ]) {
      expect(off).toContain(name);
    }
    expect(off).not.toContain("font-medium");
    expect(off).not.toContain("text-subtle-foreground");
  });

  // As above: the rules are carried; the browser measures what they do.
  test("머리말의 오른쪽 자리는 접으면 숨는 규칙을, 제목 줄은 접으면 닫는 규칙을 갖는다", () => {
    const { getByRole, container } = render(
      <AppNav>
        <AppNavList aria-label="설정">
          <AppNavTitle>워크스페이스 설정</AppNavTitle>
          <AppNavGroup label="세션" action={<a href="/sessions">전체 8</a>}>
            <AppNavItem asChild>
              <RouterLink to="/sessions/1">결제 점검</RouterLink>
            </AppNavItem>
          </AppNavGroup>
        </AppNavList>
      </AppNav>,
    );
    expect(
      getByRole("link", { name: "전체 8" }).parentElement?.className.split(" "),
    ).toContain("group-data-[collapsed=true]/app-nav:invisible");
    const title = slots(container, "app-nav-title")[0]?.className.split(" ");
    expect(title).toContain("group-data-[collapsed=true]/app-nav:invisible");
    expect(title).toContain("group-data-[collapsed=true]/app-nav:h-0!");
  });

  test("제목 줄 바로 아래 머리말은 위 간격이 좁다", () => {
    const { container } = render(
      <AppNav>
        <AppNavList aria-label="설정">
          <AppNavTitle>워크스페이스 설정</AppNavTitle>
          <AppNavGroup label="워크스페이스">
            <AppNavItem asChild>
              <RouterLink to="/settings">일반</RouterLink>
            </AppNavItem>
          </AppNavGroup>
        </AppNavList>
      </AppNav>,
    );
    const title = slots(container, "app-nav-title")[0];
    // The selector reads the title as the group's previous sibling.
    expect(title?.nextElementSibling?.getAttribute("role")).toBe("group");
    expect(
      title?.nextElementSibling?.firstElementChild?.getAttribute("data-slot"),
    ).toBe("app-nav-group");
    expect(
      slots(container, "app-nav-group")[0]?.className.split(" "),
    ).toContain("[[data-slot=app-nav-title]+*>&]:pt-4");
  });
});

describe("사이드바가 바뀌는 두 폭", () => {
  // What the caller decides in script (folded or not, a menu or not) must
  // flip at the width its `md:` and `xl:` classes flip at.
  test("본문 옆에 서는 폭과 펼친 꼴이 들어가는 폭은 Tailwind의 md·xl과 같고, 이 패키지는 그 둘을 다시 정하지 않는다", async () => {
    const theme = await Bun.file(
      Bun.resolveSync("tailwindcss/theme.css", import.meta.dir),
    ).text();
    const breakpoint = (name: string) =>
      new RegExp(`--breakpoint-${name}:\\s*([^;]+);`).exec(theme)?.[1];
    expect(breakpoint("md")).toBe("48rem");
    expect(breakpoint("xl")).toBe("80rem");
    expect(APP_NAV_BESIDE).toBe("(min-width: 48rem)");
    expect(APP_NAV_ROOMY).toBe("(min-width: 80rem)");
    const foundations = join(import.meta.dir, "../foundations");
    const styles = readdirSync(foundations).filter((file) =>
      file.endsWith(".css"),
    );
    expect(styles.length).toBeGreaterThan(2);
    for (const file of styles) {
      expect(readFileSync(join(foundations, file), "utf8")).not.toContain(
        "--breakpoint-",
      );
    }
  });
});
