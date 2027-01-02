import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { focusManager } from "@tanstack/react-query";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { assignedAgents } from "../test-support/agent-admins.ts";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import {
  workAgent,
  workSession,
  workSessionDetail,
} from "../test-support/fake-work.ts";
import { appHarness } from "../test-support/render-app.tsx";
import {
  detailAt,
  detailOf,
  LIST,
  listed,
  managerRoutes,
  routine,
  routinePath,
  TAB,
} from "./agent-detail/routine-fixtures.ts";

const { act, renderAt, screen, waitFor, within } = await appHarness();
const { phoneTabOf } = await import("./layout.tsx");

const signedIn = { "GET /v1/auth/me": () => json(200, me()) };

beforeEach(() => setViewport({ width: 390, height: 844 }));
afterEach(() => {
  setViewport({ width: 1440, height: 900 });
  localStorage.clear();
});

const header = async () => {
  await waitFor(() =>
    expect(document.querySelector('[data-slot="phone-header"]')).not.toBeNull(),
  );
  return document.querySelector('[data-slot="phone-header"]') as HTMLElement;
};
/** A page's own title stands in for its list's, which CSS then hides. */
const headerTitle = (line: HTMLElement) => {
  const title = line.querySelector('[data-slot="phone-header-title"]');
  const [own, list] = title?.querySelectorAll(":scope > span") ?? [];
  return own && list ? own.textContent || list.textContent : title?.textContent;
};
const tabBar = () => screen.findByRole("navigation", { name: "탭 메뉴" });
const tabs = (bar: HTMLElement) =>
  within(bar)
    .getAllByRole("link")
    .map((link) => [
      link.textContent,
      link.getAttribute("href"),
      link.getAttribute("aria-current"),
    ]);
const main = () => document.getElementById("main") as HTMLElement;
/** Whether the line on top says the page's title, so the h1 is not drawn. */
const titledByLine = () => main().hasAttribute("data-phone-titled");
const TABS_ROOM =
  "max-md:pb-[calc(var(--werft-shell-foot)+var(--werft-space-4))]";

// Answerable requests as the inbox list gives them: on sessions not
// necessarily shared with the reader.
const answerable = (count: number, more = false) => ({
  items: Array.from({ length: count }, (_, index) => ({
    session_id: crypto.randomUUID(),
    session_title: `세션 ${index + 1}`,
    agent_name: null,
    request: {
      kind: "permission",
      request_id: `req-${index}`,
      turn_id: "turn-1",
      attempt_id: "attempt-1",
      created_at: "2026-10-23T09:00:00.000Z",
      expires_at: "2026-10-23T09:30:00.000Z",
      tool: "Bash",
      input: { command: "ls" },
      answerable: true,
    },
  })),
  more,
});

describe("the phone's header line", () => {
  test("a page of More: its title on the line, the way back to More, no new conversation, the h1 kept for screen readers", async () => {
    renderAt("/achievements", signedIn);
    const line = await header();
    await waitFor(() => expect(headerTitle(line)).toBe("성과"));
    const back = within(line).getByRole("link", { name: "뒤로" });
    expect(back.getAttribute("href")).toBe("/more");
    expect(
      within(line).queryByRole("button", { name: "새 대화" }) === null,
    ).toBe(true);
    // Still the page's h1, so a page change has somewhere to put focus.
    await screen.findByRole("heading", { level: 1, name: "성과" });
    expect(titledByLine()).toBe(true);
    expect(main().className).toContain(
      "max-md:[&_[data-slot=page-breadcrumb]]:hidden",
    );
  });

  test.each([
    ["en", "Agents"],
    ["ja", "エージェント"],
  ] as const)(
    "에이전트 목록의 머리 제목은 %s에서도 페이지 제목이다",
    async (locale, title) => {
      renderAt("/agents", signedIn, locale);
      const line = await header();
      await waitFor(() => expect(headerTitle(line)).toBe(title));
    },
  );

  test.each([
    ["/", "현황"],
    ["/settings/workspace/", "일반"],
    // It opens from the session rules, and says its own name.
    ["/settings/workspace/runtime/packages", "설치된 프로그램"],
  ])("%s says its page's name: %s", async (path, title) => {
    renderAt(path, signedIn);
    const line = await header();
    await waitFor(() => expect(headerTitle(line)).toBe(title));
  });

  test("루틴 한 줄의 쪽은 루틴 이름을 머리에 두고 그 에이전트의 루틴 목록으로 돌아간다", async () => {
    const line = routine();
    renderAt(detailAt(line.id), {
      ...agentServer().routes,
      ...signedIn,
      [`GET ${routinePath(line.id)}`]: () => detailOf(line, []),
    });
    const head = await header();
    await waitFor(() => expect(headerTitle(head)).toBe(line.name));
    expect(
      within(head).getByRole("link", { name: "뒤로" }).getAttribute("href"),
    ).toBe(TAB);
    expect(titledByLine()).toBe(true);
  });

  test("from one of an agent's pages to another: the line and the tabs under it hold the open page's alone", async () => {
    const { history } = renderAt(`/agents/${AGENT_ID}`, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => listed([routine()]),
    });
    const user = await setupUser();
    const line = await header();
    const held = () => ({
      title: headerTitle(line),
      buttons: within(line)
        .queryAllByRole("button")
        .map((one) => one.getAttribute("aria-label") ?? one.textContent),
      tabs: [
        ...document.querySelectorAll(
          "[data-slot=phone-tabs-place] [role=tablist]",
        ),
      ].map((row) =>
        within(row as HTMLElement)
          .getAllByRole("tab")
          .map((tab) => tab.textContent),
      ),
    });
    const open = async (name: string) => {
      await user.click(
        await within(main()).findByRole("link", {
          name: new RegExp(`^${name}`),
        }),
      );
      await waitFor(() => expect(held().title).toStartWith(name));
    };
    const back = async () => {
      await act(async () => history.back());
      await waitFor(() => expect(history.location.search).toBe(""));
    };
    await within(main()).findByRole("link", { name: /^루틴/ });
    const overview = held();
    expect(overview.tabs).toEqual([]);

    await open("루틴");
    await waitFor(() =>
      expect(held().tabs).toEqual([["루틴", "추적 중인 작업"]]),
    );
    await waitFor(() => expect(held().buttons).toContain("새 루틴"));
    await back();
    await waitFor(() => expect(held()).toEqual(overview));
    await open("일반");
    expect(held().tabs).toEqual([]);
    expect(held().buttons).not.toContain("새 루틴");
    await back();
    await open("비밀 값");
    await waitFor(() =>
      expect(held().tabs).toEqual([["비밀 값", "요청 기록"]]),
    );
    await back();
    // Shown again, its own row is there again.
    await open("루틴");
    expect(held().tabs).toEqual([["루틴", "추적 중인 작업"]]);
  });

  test("the agents: their title, no way back, the new agent's button and no pen", async () => {
    const { history } = renderAt("/agents", signedIn);
    const line = await header();
    await waitFor(() => expect(headerTitle(line)).toBe("에이전트"));
    expect(within(line).queryByRole("link", { name: "뒤로" })).toBeNull();
    expect(
      within(line).queryByRole("button", { name: "새 대화" }) === null,
    ).toBe(true);
    expect(titledByLine()).toBe(true);
    // The page's own button is the line's, not twice.
    const [add, ...others] = screen.getAllByRole("button", {
      name: "새 에이전트",
    });
    expect(others.length).toBe(0);
    expect(line.contains(add as HTMLElement)).toBe(true);
    await (await setupUser()).click(add as HTMLElement);
    await waitFor(() => expect(history.location.pathname).toBe("/agents/new"));
  });

  test("the phone pen opens the new conversation dialog", async () => {
    const { history } = renderAt("/inbox", signedIn);
    const line = await header();
    within(line).getByRole("button", { name: "새 대화" }).click();
    const dialog = await screen.findByRole("dialog", { name: "새 대화" });
    within(dialog).getByRole("textbox", { name: "첫 글" });
    expect(history.location.pathname).toBe("/inbox");
  });

  // The pen follows the sidebar's [New conversation]: on every work screen a
  // person without sessions:write sees it off, with the sidebar's reason.
  const readOnly = {
    "GET /v1/auth/me": () => json(200, me(["sessions:read"], "member")),
  };
  const MISSING_SCOPE = "워크스페이스의 멤버만 할 수 있습니다.";
  for (const [path, title] of [
    ["/my-sessions", "내 세션"],
    ["/dm/agent-1", "대화"],
    // No fake for the session, so its read fails and the list's name stands in.
    ["/sessions/session-1", "내 세션"],
    ["/inbox", "수신함"],
  ] as const) {
    test(`${path}: a person who cannot write sessions sees the pen off, and a tap says why, not gone`, async () => {
      renderAt(path, readOnly);
      const line = await header();
      await waitFor(() => expect(headerTitle(line)).toBe(title));
      expect(within(line).queryByRole("link", { name: "새 대화" })).toBeNull();
      const pen = within(line).getByRole("button", { name: "새 대화" });
      // Kept on the focus and the tap, which a disabled button is not.
      expect(pen.getAttribute("aria-disabled")).toBe("true");
      expect((pen as HTMLButtonElement).disabled).toBe(false);
      // Off to the eye, as the withheld buttons around it.
      for (const token of [
        "aria-disabled:opacity-50",
        "aria-disabled:hover:bg-transparent",
        "aria-disabled:hover:text-muted-foreground",
      ]) {
        expect(pen.className.split(/\s+/)).toContain(token);
      }
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
      await (await setupUser()).click(pen);
      await waitFor(() =>
        expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
          MISSING_SCOPE,
        ),
      );
    });

    test(`${path}: a person who can write sessions gets the pen on`, async () => {
      renderAt(path, signedIn);
      const line = await header();
      await waitFor(() => expect(headerTitle(line)).toBe(title));
      const pen = within(line).getByRole("button", { name: "새 대화" });
      expect(pen.getAttribute("aria-disabled")).toBeNull();
      expect((pen as HTMLButtonElement).disabled).toBe(false);
    });
  }

  test("the agents have no pen, for a person who cannot write sessions either", async () => {
    renderAt("/agents", readOnly);
    const line = await header();
    await waitFor(() => expect(headerTitle(line)).toBe("에이전트"));
    expect(within(line).queryByRole("button", { name: "새 대화" })).toBeNull();
    expect(within(line).queryByRole("link", { name: "새 대화" })).toBeNull();
  });

  test("a session: [New conversation], back to the sessions, no tab line", async () => {
    renderAt("/sessions/session-1", signedIn);
    const line = await header();
    await waitFor(() => expect(headerTitle(line)).toBe("내 세션"));
    const start = within(line).getByRole("button", { name: "새 대화" });
    expect(start.getAttribute("title")).toBe("새 대화");
    expect(
      within(line).getByRole("link", { name: "뒤로" }).getAttribute("href"),
    ).toBe("/my-sessions");
    expect(document.querySelector('[data-slot="phone-tab-bar"]')).toBeNull();
  });

  test("a session the screen has read: the line says its title, as the design's task screen does", async () => {
    const summary = workSession("결제 오류 살피기", "idle");
    renderAt(`/sessions/${summary.id}`, {
      ...signedIn,
      [`GET /v1/sessions/${summary.id}`]: () =>
        json(200, workSessionDetail(summary)),
    });
    const line = await header();
    await waitFor(() => expect(headerTitle(line)).toBe("결제 오류 살피기"));
    expect(
      within(line).getByRole("link", { name: "뒤로" }).getAttribute("href"),
    ).toBe("/my-sessions");
    await screen.findByRole("heading", { level: 1, name: /결제 오류 살피기/ });
    expect(titledByLine()).toBe(true);
  });

  test("a session puts its side panel's button on the line before [New conversation], and says neither its title nor its state twice", async () => {
    const summary = workSession("결제 오류 살피기", "idle");
    renderAt(`/sessions/${summary.id}`, {
      ...signedIn,
      [`GET /v1/sessions/${summary.id}`]: () =>
        json(200, workSessionDetail(summary)),
    });
    const line = await header();
    const opener = await within(line).findByRole("button", {
      name: "옆 칸 열기",
    });
    const start = within(line).getByRole("button", { name: "새 대화" });
    expect(
      opener.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The page's own button gives way to the line's below md.
    const heading = await screen.findByRole("heading", { level: 1 });
    const pageHead = heading.closest("header") as HTMLElement;
    const pageOpener = within(pageHead).getByRole("button", {
      name: "옆 칸 열기",
    });
    expect(pageOpener.className.split(" ")).toContain("max-md:hidden");
    // The line says the title: the big one stays for screen readers only.
    // The state is under the talk, so the head's own leaves.
    expect(heading.textContent).toBe("결제 오류 살피기");
    expect(heading.classList.contains("max-md:sr-only")).toBe(true);
    const state = pageHead.querySelector("[data-slot=head-state]");
    expect(state?.classList.contains("max-md:hidden")).toBe(true);
    expect(
      document.querySelector("[data-slot=talk-state] [data-axis]")?.textContent,
    ).toContain("쉬는 중");
    // The line's button opens the panel as a sheet.
    await (await setupUser()).click(opener);
    expect(
      await screen.findByRole("dialog", { name: "세션 정보" }),
    ).toBeTruthy();
  });

  // The first is the one already chosen.
  test.each(["결과물", "활동", "상세"])(
    "a session's tab %s under the line opens what it names",
    async (name) => {
      const summary = workSession("결제 오류 살피기", "idle");
      renderAt(`/sessions/${summary.id}`, {
        ...signedIn,
        [`GET /v1/sessions/${summary.id}`]: () =>
          json(200, workSessionDetail(summary)),
      });
      await (await setupUser()).click(
        await screen.findByRole("tab", { name: new RegExp(name) }),
      );
      const panel = await screen.findByRole("dialog", { name: "세션 정보" });
      expect(
        within(panel).getByRole("tab", { selected: true }).textContent,
      ).toContain(name);
    },
  );

  test("the line asks for nothing: it reads the cache the screen's own read fills", async () => {
    const summary = workSession("캐시만 읽는 세션", "idle");
    const { api, services } = renderAt(`/sessions/${summary.id}`, {
      ...signedIn,
      [`GET /v1/sessions/${summary.id}`]: () =>
        json(200, workSessionDetail(summary)),
    });
    const line = await header();
    await waitFor(() => expect(headerTitle(line)).toBe("캐시만 읽는 세션"));
    expect(
      api.calls.filter(({ path }) => path === `/v1/sessions/${summary.id}`),
    ).toHaveLength(1);
    const detail = services.queryClient
      .getQueryCache()
      .getAll()
      .find(
        ({ queryKey }) =>
          queryKey.length === 3 &&
          queryKey[1] === "sessions" &&
          queryKey[2] === summary.id,
      );
    // Only the screen asks: whether it is work of the reader's own talk, its
    // detail, its agent-stop notice, its budget notice, whether its controls
    // are open, and what it watches with who may turn that off. The line, the
    // trail and the sidebar watch the cache those fill.
    expect(
      detail?.observers.filter((observer) => observer.options.enabled !== false)
        .length,
    ).toBe(7);
  });

  // The design's task screen reads its own session; the line never says the
  // one the person came from.
  for (const [who, signIn] of [
    ["a person who can write sessions", signedIn],
    ["a person who cannot write sessions", readOnly],
  ] as const) {
    test(`${who} moving to another session: the line drops the first one's title while the next is read and when its read fails`, async () => {
      const first = workSession("첫 세션 제목", "idle");
      const reading = workSession("읽는 중인 둘째", "idle");
      const failed = workSession("실패한 셋째", "idle");
      const { history } = renderAt(`/sessions/${first.id}`, {
        ...signIn,
        [`GET /v1/sessions/${first.id}`]: () =>
          json(200, workSessionDetail(first)),
        [`GET /v1/sessions/${reading.id}`]: () =>
          new Promise<Response>(() => {}),
        [`GET /v1/sessions/${failed.id}`]: () =>
          apiError(500, "INTERNAL", "boom"),
      });
      const line = await header();
      await waitFor(() => expect(headerTitle(line)).toBe("첫 세션 제목"));
      await act(() => history.push(`/sessions/${reading.id}`));
      await screen.findByText("불러오는 중입니다");
      expect(headerTitle(line)).toBe("내 세션");
      await act(() => history.push(`/sessions/${failed.id}`));
      await screen.findByRole("button", { name: "다시 시도" });
      expect(headerTitle(line)).toBe("내 세션");
    });
  }

  test("an untitled session the screen has read: the name of the person's list", async () => {
    const untitled = workSessionDetail({
      ...workSession("x", "idle"),
      title: null,
    });
    renderAt(`/sessions/${untitled.id}`, {
      ...signedIn,
      [`GET /v1/sessions/${untitled.id}`]: () => json(200, untitled),
    });
    const line = await header();
    // Its short id heads the page once the screen has the session.
    await screen.findByRole("heading", {
      level: 1,
      name: untitled.id.slice(0, 8),
    });
    expect(headerTitle(line)).toBe("내 세션");
    expect(
      within(line).getByRole("link", { name: "뒤로" }).getAttribute("href"),
    ).toBe("/my-sessions");
  });

  test("a session still being read: the name of the person's list", async () => {
    const reading = workSession("읽는 중인 세션", "idle");
    renderAt(`/sessions/${reading.id}`, {
      ...signedIn,
      [`GET /v1/sessions/${reading.id}`]: () => new Promise<Response>(() => {}),
    });
    const line = await header();
    await waitFor(() => expect(headerTitle(line)).toBe("내 세션"));
    expect(screen.queryByRole("link", { name: "내 세션" })).toBeNull();
  });

  test("a session whose read failed: the name of the person's list", async () => {
    const failed = workSession("실패한 세션", "idle");
    renderAt(`/sessions/${failed.id}`, {
      ...signedIn,
      [`GET /v1/sessions/${failed.id}`]: () =>
        apiError(500, "INTERNAL", "boom"),
    });
    const line = await header();
    // The first frame says the row's word too: wait for the failure first.
    await screen.findByRole("button", { name: "다시 시도" });
    expect(screen.queryByRole("link", { name: "내 세션" })).toBeNull();
    expect(headerTitle(line)).toBe("내 세션");
    expect(screen.queryByText("실패한 세션")).toBeNull();
  });

  test("a session whose read fails after its title showed: the old title goes too, as the trail does", async () => {
    const summary = workSession("사라질 세션", "idle");
    let fail = false;
    renderAt(`/sessions/${summary.id}`, {
      ...signedIn,
      [`GET /v1/sessions/${summary.id}`]: () =>
        fail
          ? apiError(404, "NOT_FOUND", "gone")
          : json(200, workSessionDetail(summary)),
    });
    const line = await header();
    await waitFor(() => expect(headerTitle(line)).toBe("사라질 세션"));
    fail = true;
    // A refetch on focus, as the live read does on its own.
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await waitFor(() => expect(headerTitle(line)).toBe("내 세션"));
    focusManager.setFocused(undefined);
  });

  test("a page no item names for this person still leads back to More", async () => {
    renderAt("/", { "GET /v1/auth/me": () => json(200, memberMe()) });
    const line = await header();
    await waitFor(() =>
      expect(
        within(line).getByRole("link", { name: "뒤로" }).getAttribute("href"),
      ).toBe("/more"),
    );
    expect(headerTitle(line)).toBe("현황");
    expect(titledByLine()).toBe(true);
  });

  test("a workspace settings page no item names for a member leads back to the list of the settings pages", async () => {
    renderAt("/settings/workspace/runtime/packages", {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const line = await header();
    await waitFor(() =>
      expect(
        within(line).getByRole("link", { name: "뒤로" }).getAttribute("href"),
      ).toBe("/more/settings"),
    );
    expect(headerTitle(line)).toBe("설치된 프로그램");
  });

  test("my account leads back to More, where its row is", async () => {
    renderAt("/account", signedIn);
    const line = await header();
    await waitFor(() => expect(headerTitle(line)).toBe("내 계정"));
    expect(
      within(line).getByRole("link", { name: "뒤로" }).getAttribute("href"),
    ).toBe("/more");
    expect(titledByLine()).toBe(true);
  });

  test("the new-agent form has its own title on the line and leads back to the list", async () => {
    renderAt("/agents/new", signedIn);
    const line = await header();
    await waitFor(() => expect(headerTitle(line)).toBe("새 에이전트"));
    const back = within(line).getByRole("link", { name: "뒤로" });
    expect(back.getAttribute("href")).toBe("/agents");
    // The list above is not the page shown.
    expect(back.getAttribute("aria-current")).toBeNull();
    expect(titledByLine()).toBe(true);
  });

  // The members page and the usage page keep their title over every tab.
  for (const [path, title, list] of [
    ["/members/invites", "멤버", "/more/settings"],
    ["/operations/usage", "사용량", "/more"],
  ] as const) {
    test(`${path} is a tab of its item's page: the title on the line, back to ${list}`, async () => {
      renderAt(path, signedIn);
      const line = await header();
      await waitFor(() => expect(headerTitle(line)).toBe(title));
      expect(
        within(line).getByRole("link", { name: "뒤로" }).getAttribute("href"),
      ).toBe(list);
      expect(titledByLine()).toBe(true);
    });
  }

  for (const [path, title] of [
    ["/agents/slack-approvals", "Slack 앱 승인"],
    ["/agents/ownerless", "관리자 없는 에이전트"],
  ] as const) {
    test(`${path} opens from the agents' ⋯: its own title on the line, back to the agents`, async () => {
      renderAt(path, signedIn);
      const line = await header();
      await waitFor(() => expect(headerTitle(line)).toBe(title));
      expect(
        within(line).getByRole("link", { name: "뒤로" }).getAttribute("href"),
      ).toBe("/agents");
    });
  }

  test("More itself: its title, no way back", async () => {
    renderAt("/more", signedIn);
    const line = await header();
    await waitFor(() => expect(headerTitle(line)).toBe("더보기"));
    expect(within(line).queryByRole("link", { name: "뒤로" })).toBeNull();
  });

  // The owner side's "Workspace settings" row and the settings' "General" share
  // this address; the line says the page's own word, as its h1 does.
  for (const [locale, title] of [
    ["ko", "일반"],
    ["en", "General"],
    ["ja", "一般"],
  ] as const) {
    test(`the general settings page says "${title}" on the line, in ${locale}`, async () => {
      renderAt("/settings/workspace", signedIn, locale);
      const line = await header();
      await waitFor(() => expect(headerTitle(line)).toBe(title));
      expect(
        within(line)
          .getAllByRole("link")
          .find((link) => link.getAttribute("href") === "/more/settings"),
      ).toBeDefined();
    });
  }

  // Slack returns to the second address, still under its old name.
  for (const [path, title] of [
    ["/account/api-keys/new", "새 개인 키"],
    ["/settings/linked-accounts/slack", "연동 계정"],
  ] as const) {
    test(`${path} says its own title and leads back to my account`, async () => {
      renderAt(path, signedIn);
      const line = await header();
      await waitFor(() => expect(headerTitle(line)).toBe(title));
      expect(
        within(line).getByRole("link", { name: "뒤로" }).getAttribute("href"),
      ).toBe("/account");
      expect(titledByLine()).toBe(true);
    });
  }
});

describe("the phone's tab line", () => {
  test("five tabs in the design's order; on a page of More that one is the current one", async () => {
    renderAt("/achievements", signedIn);
    const bar = await tabBar();
    await waitFor(() =>
      expect(tabs(bar)).toEqual([
        ["수신함", "/inbox", null],
        ["에이전트", "/agents", null],
        ["내 비서", "/agents/assistant", null],
        ["세션", "/my-sessions", null],
        ["더보기", "/more", "page"],
      ]),
    );
    expect(main().className).toContain(TABS_ROOM);
  });

  test("whoever has no assistant to open has no tab for one", async () => {
    renderAt("/achievements", {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const bar = await tabBar();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(tabs(bar).map(([name]) => name)).toEqual([
      "수신함",
      "에이전트",
      "세션",
      "더보기",
    ]);
  });

  for (const [path, name] of [
    ["/agents", "에이전트"],
    ["/my-sessions", "세션"],
    ["/sessions", "세션"],
  ] as const) {
    test(`on ${path} the ${name} tab is the only current one`, async () => {
      renderAt(path, signedIn);
      const bar = await tabBar();
      await waitFor(() =>
        expect(
          tabs(bar)
            .filter(([, , current]) => current === "page")
            .map(([label]) => label),
        ).toEqual([name]),
      );
    });
  }

  for (const [path, tab] of [
    ["/inbox", "inbox"],
    ["/inbox/", "inbox"],
    ["/agents", "agents"],
    ["/agents/agent-1", "agents"],
    ["/agents/assistant", "assistant"],
    ["/dm/agent-1", "agents"],
    ["/my-sessions", "sessions"],
    ["/sessions", "sessions"],
    ["/more", "more"],
    ["/", "more"],
    ["/settings/workspace", "more"],
    ["/inboxes", "more"],
  ] as const) {
    test(`${path} belongs to the ${tab} tab`, () => {
      expect(phoneTabOf(path)).toBe(tab);
    });
  }

  const noAgents = () => json(200, { items: [], next_cursor: null });

  test("the inbox tab counts the requests the reader may answer", async () => {
    renderAt("/more", {
      ...signedIn,
      "GET /v1/pending-requests": () => json(200, answerable(3)),
      "GET /v1/agents": noAgents,
    });
    const bar = await tabBar();
    const inbox = await within(bar).findByRole("link", {
      name: "수신함 할 일 3개",
    });
    const pill = inbox.querySelector('[data-slot="item-count"]');
    expect(pill?.textContent).toBe("3");
    expect(pill?.getAttribute("data-tone")).toBe("attention");
  });

  test("the inbox tab counts the setup the inbox lists too", async () => {
    renderAt("/more", {
      ...signedIn,
      "GET /v1/pending-requests": () => json(200, answerable(1)),
      "GET /v1/agents": () =>
        json(200, {
          items: [
            workAgent("설치 전", { summary: { slack_action: "install" } }),
            workAgent("다 됨"),
          ],
          next_cursor: null,
        }),
    });
    const bar = await tabBar();
    const inbox = await within(bar).findByRole("link", {
      name: "수신함 할 일 2개",
    });
    expect(inbox.querySelector('[data-slot="item-count"]')?.textContent).toBe(
      "2",
    );
  });

  const administered =
    (agents: readonly ReturnType<typeof workAgent>[]) => () => {
      // The answer holds whole agents, without the list's card fields.
      const base = agentServer().detail().agent;
      return assignedAgents(
        agents.map(({ id, name }) => ({ ...base, id, name })),
      );
    };

  test("a member counts the setup of the agents they administer alone", async () => {
    const mine = workAgent("내 것", { summary: { slack_action: "install" } });
    const quiet = workAgent("다 됨");
    const other = workAgent("남의 것", {
      summary: { slack_action: "install" },
    });
    renderAt("/more", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/pending-requests": () => json(200, answerable(0)),
      "GET /v1/assigned-agents": administered([mine, quiet]),
      "GET /v1/agents": () =>
        json(200, { items: [mine, quiet, other], next_cursor: null }),
    });
    await within(await tabBar()).findByRole("link", {
      name: "수신함 할 일 1개",
    });
  });

  test("a member whose agents' setup read failed draws no 0", async () => {
    const { api } = renderAt("/more", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/pending-requests": () => json(200, answerable(0)),
      "GET /v1/assigned-agents": administered([workAgent("내 것")]),
      "GET /v1/agents": () =>
        json(500, { error: { code: "INTERNAL", message: "no" } }),
    });
    const bar = await tabBar();
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === "/v1/agents")).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const inbox = within(bar).getByRole("link", { name: /^수신함/ });
    expect(inbox.querySelector('[data-slot="item-count"]')).toBeNull();
  });

  test("a member who administers no agent has no setup to wait for", async () => {
    renderAt("/more", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/pending-requests": () => json(200, answerable(1)),
      "GET /v1/assigned-agents": administered([]),
    });
    await within(await tabBar()).findByRole("link", {
      name: "수신함 할 일 1개",
    });
  });

  test("a list cut short says there are more", async () => {
    renderAt("/more", {
      ...signedIn,
      "GET /v1/pending-requests": () => json(200, answerable(2, true)),
    });
    const bar = await tabBar();
    const inbox = await within(bar).findByRole("link", {
      name: "수신함 할 일 2개 이상",
    });
    expect(inbox.querySelector('[data-slot="item-count"]')?.textContent).toBe(
      "2+",
    );
  });

  test("nothing to answer shows no count", async () => {
    const { api } = renderAt("/more", {
      ...signedIn,
      "GET /v1/pending-requests": () => json(200, answerable(0)),
      "GET /v1/agents": noAgents,
    });
    const bar = await tabBar();
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === "/v1/agents")).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const inbox = within(bar).getByRole("link", { name: "수신함" });
    expect(inbox.querySelector('[data-slot="item-count"]')).toBeNull();
  });

  for (const [when, agents] of [
    ["failed", () => json(500, { error: { code: "INTERNAL", message: "no" } })],
    ["is still out", () => new Promise<Response>(() => {})],
  ] as const) {
    test(`no request and a setup read that ${when} draws no 0`, async () => {
      const { api } = renderAt("/more", {
        ...signedIn,
        "GET /v1/pending-requests": () => json(200, answerable(0)),
        "GET /v1/agents": agents,
      });
      const bar = await tabBar();
      await waitFor(() =>
        expect(api.calls.some((call) => call.path === "/v1/agents")).toBe(true),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      const inbox = within(bar).getByRole("link", { name: /^수신함/ });
      expect(inbox.querySelector('[data-slot="item-count"]')).toBeNull();
    });
  }

  test("requests counted while the setup read failed say there may be more", async () => {
    renderAt("/more", {
      ...signedIn,
      "GET /v1/pending-requests": () => json(200, answerable(2)),
      "GET /v1/agents": () =>
        json(500, { error: { code: "INTERNAL", message: "no" } }),
    });
    await within(await tabBar()).findByRole("link", {
      name: "수신함 할 일 2개 이상",
    });
  });

  test("a list that failed draws no count", async () => {
    const { api } = renderAt("/more", {
      ...signedIn,
      "GET /v1/pending-requests": () =>
        json(500, { error: { code: "INTERNAL", message: "down" } }),
    });
    const bar = await tabBar();
    await waitFor(() =>
      expect(
        api.calls.some((call) => call.path === "/v1/pending-requests"),
      ).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const inbox = within(bar).getByRole("link", { name: /^수신함/ });
    expect(inbox.textContent).toBe("수신함");
    expect(inbox.querySelector('[data-slot="item-count"]')).toBeNull();
  });

  test("requests the reader may not read draw no count, though setup waits", async () => {
    const { api } = renderAt("/more", {
      ...signedIn,
      "GET /v1/pending-requests": () => apiError(403, "FORBIDDEN", "Forbidden"),
      "GET /v1/agents": () =>
        json(200, {
          items: [
            workAgent("하나", { summary: { slack_action: "install" } }),
            workAgent("둘", { summary: { slack_action: "install" } }),
          ],
          next_cursor: null,
        }),
    });
    const bar = await tabBar();
    await waitFor(() =>
      expect(
        ["/v1/pending-requests", "/v1/agents"].every((path) =>
          api.calls.some((call) => call.path === path),
        ),
      ).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const inbox = within(bar).getByRole("link", { name: /^수신함/ });
    expect(inbox.textContent).toBe("수신함");
    expect(inbox.querySelector('[data-slot="item-count"]')).toBeNull();
  });

  test("a conversation fills the phone: no tab line, the header leads back to its list and says the title once", async () => {
    renderAt("/dm/agent-1", signedIn);
    const line = await header();
    await waitFor(() => expect(headerTitle(line)).toBe("대화"));
    const back = within(line).getByRole("link", { name: "뒤로" });
    expect(back.getAttribute("href")).toBe("/agents");
    expect(back.getAttribute("aria-current")).toBeNull();
    expect(document.querySelector('[data-slot="phone-tab-bar"]')).toBeNull();
    expect(main().className).not.toContain(TABS_ROOM);
    // The page's h1 is the same word: kept for screen readers only.
    expect(titledByLine()).toBe(true);
  });

  test("with the tab line, what sticks to the screen's foot stands on it", async () => {
    renderAt("/agents", signedIn);
    await tabBar();
    expect(main().className).toContain(
      "max-md:[--werft-shell-foot:var(--werft-layout-mobile-tabbar-height)]",
    );
  });

  test("reading order: header, page, then the tab line", async () => {
    renderAt("/agents", signedIn);
    const bar = await tabBar();
    const line = await header();
    expect(
      line.compareDocumentPosition(main()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      main().compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
