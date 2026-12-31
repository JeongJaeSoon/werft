import { afterEach, describe, expect, test } from "bun:test";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { SIDEBAR_FOLD_STORAGE_KEY } from "../components/sidebar-fold.ts";
import { THEME_STORAGE_KEY } from "../components/theme.ts";
import { agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  keys,
  me,
  memberMe,
  SCOPE,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { workSession, workSessionDetail } from "../test-support/fake-work.ts";
import { appHarness, WAITING_SESSIONS } from "../test-support/render-app.tsx";

const { act, renderAt, screen, waitFor, within } = await appHarness();

const AT = "2026-10-11T08:14:02.000Z";
const waiting = (id: string) => ({
  id,
  revision: 1,
  admission_state: "active",
  status: "needs_input",
  runtime: {
    kind: "claude_agent_sdk",
    version: "1.0.0",
    connection_id: "default",
    model: "model-default",
    permission_mode: "default",
  },
  repository_id: "demo",
  current_turn_id: "1",
  queued_turn_count: 0,
  model: "model-default",
  last_event_at: AT,
  created_at: AT,
  updated_at: AT,
});
const FIRST = "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01";
const AGENT_COUNTS = "GET /v1/agents/counts";
const agentsWithoutManager = (withoutManager: number) => () =>
  json(200, {
    counts: {
      all: withoutManager,
      assigned: 0,
      active: withoutManager,
      draft: 0,
      inactive: 0,
      without_manager: withoutManager,
      slack_installed: 0,
    },
  });
/** The agents row with its badge, as it is heard. */
const agentsRow = (withoutManager: number) => ({
  name: `에이전트 관리 관리자 없는 에이전트 ${withoutManager}개`,
});

const signedIn = {
  "GET /v1/auth/me": () => json(200, me()),
  "PATCH /v1/auth/me": () => new Response(null, { status: 204 }),
};

// The work side with no agent and no session: the inbox, then each list's
// heading link and the row that stands for it folded.
const WORK_ROWS = [
  ["수신함", "/inbox"],
  ["전체 0", "/dm"],
  ["에이전트 모두 보기 0", "/dm"],
  ["전체 0", "/my-sessions"],
  ["세션 모두 보기 0", "/my-sessions"],
];

// The column inside <main> that centres up to the screen's width.
const contentColumn = () =>
  document.getElementById("main")?.firstElementChild as HTMLElement | null;

afterEach(() => {
  delete document.documentElement.dataset.theme;
  localStorage.clear();
});

const appSidebar = () =>
  document.querySelector('[data-slot="app-sidebar"]') as HTMLElement;
const rows = (nav: HTMLElement) =>
  within(nav)
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);
const pressed = () =>
  within(screen.getByRole("group", { name: "업무·관리 전환" }))
    .getAllByRole("button")
    .map((item) => [item.textContent, item.getAttribute("aria-pressed")]);

describe("app shell", () => {
  // The owner side. The overview is the workspace owners' alone; members and
  // settings are the managers'. A member reaches their own settings from the
  // account menu.
  const ADMIN_ROWS = [
    ["현황", "/"],
    ["에이전트 관리", "/agents"],
    ["세션 관리", "/sessions"],
    ["사용량", "/operations/usage"],
    ["성과", "/achievements"],
    ["멤버", "/members"],
    ["팀", "/teams"],
    ["패키지 보안", "/package-security"],
    ["워크스페이스 설정", "/settings/workspace"],
  ];
  const MEMBER_ROWS = [
    ["에이전트 관리", "/agents"],
    ["세션 관리", "/sessions"],
    ["사용량", "/operations/usage"],
    ["성과", "/achievements"],
  ];
  for (const [role, signedInAs, expected] of [
    ["owner", me(), ADMIN_ROWS],
    ["admin", me(undefined, "owner"), ADMIN_ROWS],
    ["member", memberMe(), MEMBER_ROWS],
  ] as const) {
    test(`the owner side an ${role} sees`, async () => {
      renderAt("/agents", { "GET /v1/auth/me": () => json(200, signedInAs) });
      const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
      await waitFor(() =>
        expect(rows(nav)).toEqual(expected as unknown as string[][]),
      );
      expect(pressed()).toEqual([
        ["업무", "false"],
        ["관리", "true"],
      ]);
    });
  }

  test("an open console drops the manager rows once told its rights changed, with no reload", async () => {
    let signedInAs = me();
    let push = (_frame: string) => {};
    renderAt("/agents", {
      "GET /v1/auth/me": () => json(200, signedInAs),
      "GET /v1/console/stream": () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              push = (frame) =>
                controller.enqueue(new TextEncoder().encode(frame));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    });
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    await waitFor(() => expect(rows(nav)).toEqual(ADMIN_ROWS));
    signedInAs = memberMe();
    push("event: resync\ndata: {}\n\n");
    await waitFor(() => expect(rows(nav)).toEqual(MEMBER_ROWS));
  });

  test("the 현황 row draws the grid icon of the design, not a house", async () => {
    renderAt("/agents", signedIn);
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    const row = await within(nav).findByRole("link", { name: "현황" });
    expect(row.getAttribute("href")).toBe("/");
    const icon = row.querySelector("svg");
    expect(icon?.getAttribute("class")).toContain("lucide-layout-dashboard");
    expect(icon?.getAttribute("class")).not.toContain("lucide-house");
  });

  test("an address on the work side shows the work rows alone", async () => {
    renderAt("/dm", signedIn);
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    await waitFor(() => expect(rows(nav)).toEqual(WORK_ROWS));
    expect(pressed()).toEqual([
      ["업무", "true"],
      ["관리", "false"],
    ]);
  });

  test("/teams is a work-side page to a member, and a row of the owner side to who manages teams", async () => {
    const member = renderAt("/teams", {
      ...signedIn,
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const nav = () => screen.findByRole("navigation", { name: "주요 메뉴" });
    await waitFor(async () => expect(rows(await nav())).toEqual(WORK_ROWS));
    expect(pressed()).toEqual([
      ["업무", "true"],
      ["관리", "false"],
    ]);
    await screen.findByRole("heading", { level: 1, name: "팀" });
    member.container.remove();

    renderAt("/teams", signedIn);
    const row = await within(await nav()).findByRole("link", { name: "팀" });
    expect(row.getAttribute("aria-current")).toBe("page");
    expect(pressed()).toEqual([
      ["업무", "false"],
      ["관리", "true"],
    ]);
  });

  // The account menu leads to it, and so does the way back from Slack.
  for (const path of ["/account", "/settings/linked-accounts/slack"]) {
    test(`${path} has no row but is a work-side page`, async () => {
      renderAt(path, signedIn);
      const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
      await waitFor(() => expect(rows(nav)).toEqual(WORK_ROWS));
      expect(pressed()).toEqual([
        ["업무", "true"],
        ["관리", "false"],
      ]);
    });
  }

  // The settings pages take the manager rows' place in the list.
  test("a settings page stays on the owner side, listing the settings", async () => {
    renderAt("/settings/workspace/login", signedIn);
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    await waitFor(() =>
      expect(rows(nav)[0]).toEqual(["일반", "/settings/workspace"]),
    );
    expect(
      within(nav).queryByRole("link", { name: "에이전트 관리" }) === null,
    ).toBe(true);
    expect(pressed()).toEqual([
      ["업무", "false"],
      ["관리", "true"],
    ]);
  });

  for (const [role, signedInAs, first, title] of [
    ["an owner", me(), "/", "현황"],
    ["a member", memberMe(), "/agents", "에이전트 관리"],
  ] as const) {
    test(`the switch takes ${role} to each side's first row`, async () => {
      const { history } = renderAt("/sessions", {
        "GET /v1/auth/me": () => json(200, signedInAs),
      });
      await screen.findByRole("heading", { level: 1, name: "세션 관리" });
      const user = await setupUser();
      await user.click(screen.getByRole("button", { name: "업무" }));
      await waitFor(() => expect(history.location.pathname).toBe("/inbox"));
      await waitFor(() =>
        expect(pressed()).toEqual([
          ["업무", "true"],
          ["관리", "false"],
        ]),
      );
      await user.click(screen.getByRole("button", { name: "관리" }));
      await waitFor(() => expect(history.location.pathname).toBe(first));
      await screen.findByRole("heading", { level: 1, name: title });
    });
  }

  test("the list has no group heading and no button, and its rows carry plain line icons", async () => {
    renderAt("/", signedIn);
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    await waitFor(() =>
      expect(within(nav).getAllByRole("link")).toHaveLength(9),
    );
    expect(within(nav).queryAllByRole("group")).toHaveLength(0);
    expect(nav.querySelectorAll("[data-slot=app-nav-group]")).toHaveLength(0);
    expect(within(nav).queryAllByRole("button")).toHaveLength(0);
    expect(nav.querySelectorAll("[aria-expanded]")).toHaveLength(0);
    // Plain line icons: no coloured tile behind them.
    expect(nav.querySelectorAll("[data-slot=icon-tile]")).toHaveLength(0);
    expect(
      nav.querySelectorAll("a[data-slot=app-nav-item] > svg"),
    ).toHaveLength(9);
  });

  test("the sidebar foot is the person's row alone: no bell, the avatar shows", async () => {
    renderAt("/", {
      ...signedIn,
      [AGENT_COUNTS]: agentsWithoutManager(1),
    });
    // What waits is on the row it is about, not on a bell.
    await screen.findByRole("link", agentsRow(1));
    const sidebar = appSidebar();
    const region = within(sidebar).getByRole("region", { name: "사용자 메뉴" });
    expect(region.querySelector('[data-slot="avatar"]')).not.toBeNull();
    expect(region.parentElement?.dataset.slot).toBe("app-nav-foot");
    expect(region.parentElement?.querySelectorAll("a")).toHaveLength(0);
  });

  test("the person's row reads the name and the role, and holds the address for a hover", async () => {
    renderAt("/", signedIn);
    const region = await screen.findByRole("region", { name: "사용자 메뉴" });
    const row = within(region).getByRole("button", { name: "Owner · 오너" });
    expect(row.dataset.slot).toBe("app-nav-item");
    expect(row.getAttribute("title")).toBe("owner@example.com");
    // A row of the list's shape, not a pill.
    expect(row.className.split(" ")).toContain("rounded-control");
    expect(row.className.split(" ")).not.toContain("rounded-full");
    expect(row.textContent).toBe("OWOwner · 오너");
  });

  test("the avatar shows the given name of a Korean name", async () => {
    renderAt("/", {
      "GET /v1/auth/me": () => {
        const signedInAs = me(undefined, "owner");
        return json(200, {
          ...signedInAs,
          user: { ...signedInAs.user, display_name: "정서윤" },
        });
      },
    });
    const region = await screen.findByRole("region", { name: "사용자 메뉴" });
    expect(region.querySelector('[data-slot="avatar"]')?.textContent).toBe(
      "서윤",
    );
  });

  for (const [path, title] of [
    ["/inbox", "수신함 · Werft"],
    ["/agents", "에이전트 관리 · Werft"],
    ["/account", "내 계정 · Werft"],
  ] as const) {
    test(`${path} names itself in the browser tab: ${title}`, async () => {
      renderAt(path, signedIn);
      await waitFor(() => expect(document.title).toBe(title));
    });
  }

  test("the login screen names itself in the browser tab", async () => {
    renderAt("/login", {
      "GET /v1/auth/me": () => apiError(401, "UNAUTHORIZED", "Unauthorized"),
    });
    const heading = await screen.findByRole("heading", { level: 1 });
    await waitFor(() =>
      expect(document.title).toBe(`${heading.textContent} · Werft`),
    );
  });

  test("a session names the tab after its title, without the status beside it", async () => {
    const session = workSession("결제 웹훅 재시도", "idle");
    renderAt(`/sessions/${session.id}`, {
      ...signedIn,
      [`GET /v1/sessions/${session.id}`]: () =>
        json(200, workSessionDetail(session)),
    });
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() =>
      expect(document.title).toBe("결제 웹훅 재시도 · Werft"),
    );
  });

  test("an agent's tab is named after it, without the avatar's initials", async () => {
    const server = agentServer();
    const { agent } = server.detail();
    renderAt(`/agents/${agent.id}`, { ...signedIn, ...server.routes });
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(document.title).toBe(`${agent.name} · Werft`));
  });

  test("the workspace name links to the first screen", async () => {
    renderAt("/agents", signedIn);
    const head = await waitFor(() => {
      const found = document.querySelector("[data-slot=app-nav-head] a");
      if (!found) throw new Error("no link in the sidebar's head");
      return found;
    });
    expect(head.getAttribute("href")).toBe("/");
  });

  test("a member keeps their own settings in the account menu", async () => {
    renderAt("/", { "GET /v1/auth/me": () => json(200, memberMe()) });
    const region = await screen.findByRole("region", { name: "사용자 메뉴" });
    const user = await setupUser();
    await user.click(
      within(region).getByRole("button", {
        name: "Owner · 멤버",
      }),
    );
    const menu = screen.getByRole("menu", {
      name: "Owner · 멤버",
    });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => [item.textContent, item.getAttribute("href")]),
    ).toEqual([
      ["모든 팀 보기", "/teams"],
      ["내 계정", "/account"],
      ["연동 계정", "/account#linked-accounts"],
      ["언어한국어", null],
      ["테마시스템 설정", null],
      ["개인 API 키", "/account#api-keys"],
      [
        "Werft 문서(새 탭에서 열림)",
        "https://jeongjaesoon.github.io/werft/ko/",
      ],
      ["로그아웃", null],
    ]);
  });

  // The line above a page's title: the way up from it, read by its name.
  const trails = () => screen.queryAllByRole("navigation", { name: "위치" });
  /** What stands right above the title's line; null when that line is first. */
  const lineAbove = (heading: HTMLElement) =>
    heading.closest("[data-slot=page-title]")?.parentElement
      ?.previousElementSibling ?? null;

  test("from md there is no phone line on top or at the foot, and the page keeps its title and trail", async () => {
    renderAt("/sessions", signedIn);
    await screen.findByRole("heading", { level: 1, name: "세션 관리" });
    expect(document.querySelector('[data-slot="phone-header"]')).toBeNull();
    expect(screen.queryByRole("navigation", { name: "탭 메뉴" })).toBeNull();
    const main = document.getElementById("main") as HTMLElement;
    expect(main.className).not.toContain("sr-only");
    expect(main.className).not.toContain("mobile-tabbar-height");
  });

  for (const [path, title] of [
    ["/", "현황"],
    ["/sessions", "세션 관리"],
    ["/agents", "에이전트 관리"],
    ["/operations", "사용량"],
    ["/operations/limits", "사용량"],
    ["/achievements", "성과"],
  ] as const) {
    test(`${path} is a sidebar item's own page: ${title} is the first line, with no trail above it`, async () => {
      renderAt(path, signedIn);
      const heading = await screen.findByRole("heading", {
        level: 1,
        name: title,
      });
      expect(trails()).toHaveLength(0);
      expect(lineAbove(heading)).toBeNull();
    });
  }

  test("a member opening the owner side's teams lands on their own, under work, with no trail", async () => {
    const { history } = renderAt("/members/teams", {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await screen.findByRole("heading", { level: 1, name: "팀" });
    expect(history.location.pathname).toBe("/teams");
    expect(trails()).toHaveLength(0);
  });

  // A settings page the member's list leaves out but lets them read by
  // address: nothing in the sidebar or the list says where they are, so the
  // trail has to.
  test("a member on a settings page outside their list still reads its area", async () => {
    renderAt("/settings/workspace/runtime/packages", {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const heading = await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(trails()).toHaveLength(1));
    expect(trails()[0]?.textContent).toBe("워크스페이스 설정");
    expect(lineAbove(heading) === trails()[0]).toBe(true);
  });

  // An address with no screen under the settings root is not one of the
  // area's pages: it must not read as the "일반" page it shares a prefix with.
  for (const path of [
    "/settings/workspace/connections",
    "/settings/workspace/nothing/here",
  ]) {
    test(`${path} has no screen and reads no trail`, async () => {
      renderAt(path, signedIn);
      await screen.findByRole("navigation", { name: "주요 메뉴" });
      await waitFor(() =>
        expect(document.getElementById("main")?.textContent).not.toBe(""),
      );
      expect(trails()).toHaveLength(0);
      expect(
        screen.queryByRole("heading", { level: 1, name: "일반" }),
      ).toBeNull();
    });
  }

  for (const [path, area] of [
    ["/settings/workspace", "워크스페이스 설정"],
    ["/settings/workspace/", "워크스페이스 설정"],
    ["/settings/workspace/integrations/slack", "워크스페이스 설정"],
    ["/settings/workspace/api-keys", "워크스페이스 설정"],
  ] as const) {
    test(`${path} reads its area, ${area}, once above its title`, async () => {
      renderAt(path, signedIn);
      const heading = await screen.findByRole("heading", { level: 1 });
      await waitFor(() => expect(trails()).toHaveLength(1));
      const [trail] = trails();
      expect(trail?.textContent).toBe(area);
      // Words, not a link: the area is no page of its own.
      expect(within(trail as HTMLElement).queryByRole("link")).toBeNull();
      expect(lineAbove(heading) === trail).toBe(true);
    });
  }

  // These screens name their own way up; the shell's trail does not stack a
  // second line over it.
  for (const [path, links] of [
    ["/account/api-keys/new", [["개인 API 키", "/account#api-keys"]]],
    [
      "/account/api-keys/agents/new",
      [["에이전트 API 키", "/account#agent-keys"]],
    ],
    ["/settings/linked-accounts/slack", [["내 계정", "/account"]]],
    [
      "/settings/workspace/login/sso",
      [["로그인", "/settings/workspace/login"]],
    ],
    [
      "/settings/workspace/skills/deploy-check",
      [["스킬", "/settings/workspace/skills"]],
    ],
    [
      "/settings/workspace/skills/repositories/repo-1",
      [
        ["스킬", "/settings/workspace/skills"],
        ["저장소", "/settings/workspace/skills?tab=repositories"],
      ],
    ],
    [
      "/settings/workspace/skills/deploy-check/versions/v-1",
      [
        ["스킬", "/settings/workspace/skills"],
        ["deploy-check", "/settings/workspace/skills/deploy-check"],
      ],
    ],
  ] as const) {
    test(`${path} keeps one trail, its own, and no crumb repeats its title`, async () => {
      renderAt(path, signedIn);
      const heading = await screen.findByRole("heading", { level: 1 });
      await waitFor(() => expect(trails()).toHaveLength(1));
      const [trail] = trails();
      expect(
        within(trail as HTMLElement)
          .getAllByRole("link")
          .map((link) => [link.textContent, link.getAttribute("href")]),
      ).toEqual(links as unknown as string[][]);
      // Links only: no crumb for the page itself trails them.
      expect(trail?.textContent).toBe(links.map(([text]) => text).join(""));
      expect(trail?.querySelector("[aria-current]")).toBeNull();
      expect(trail?.textContent).not.toContain(heading.textContent ?? "");
    });
  }

  // Home and the sessions list answer waiting requests on the line, and the
  // tools tab shows the picked tool under its table, so they sit in the
  // shared frame like settings and forms.
  for (const [path, title] of [
    ["/", "현황"],
    ["/sessions", "세션 관리"],
    ["/operations/tools", "사용량"],
    ["/account", "내 계정"],
    ["/settings/workspace", "일반"],
    ["/settings/workspace/", "일반"],
    ["/settings/workspace/integrations/slack", "Slack"],
    ["/account/api-keys/new", "새 개인 키"],
  ] as const) {
    test(`${path} sits in the one page frame`, async () => {
      renderAt(path, signedIn);
      await screen.findByRole("heading", { level: 1, name: title });
      const frame = contentColumn();
      expect(frame?.dataset.slot).toBe("page-frame");
      expect(frame?.className).toContain("md:px-[var(--werft-gutter)]");
      expect(
        frame?.querySelector('[data-slot="page-frame-body"]')?.className,
      ).toContain("max-w-[var(--werft-w-page)]");
    });
  }

  // A list runs to the frame's edge and a settings page keeps to the settings
  // column, which the frame decides: nothing between them caps the width.
  for (const [path, title, fit] of [
    ["/sessions", "세션 관리", undefined],
    ["/account", "내 계정", "settings"],
    ["/settings/workspace", "일반", "settings"],
    ["/settings/workspace/integrations/slack", "Slack", "settings"],
    ["/settings/workspace/integrations/github", "GitHub", "settings"],
    ["/settings/workspace/api-keys", "API 키", "settings"],
    ["/settings/workspace/permissions", "역할과 권한", undefined],
    ["/account/api-keys/new", "새 개인 키", undefined],
    ["/agents/new", "새 에이전트", undefined],
  ] as const) {
    test(`${path} takes the whole frame, or the settings column`, async () => {
      renderAt(path, signedIn);
      const heading = await screen.findByRole("heading", {
        level: 1,
        name: title,
      });
      const capped: string[] = [];
      let el = heading.closest('[data-slot="page"]');
      for (
        ;
        el && el.getAttribute("data-slot") !== "page-frame-body";
        el = el.parentElement
      ) {
        // Not `in-data-[fit=settings]:max-w-…`, which waits for the frame's word.
        if (/(^|\s)max-w-/.test(el.className)) capped.push(el.className);
      }
      expect(contentColumn()?.dataset.fit).toBe(fit);
      expect(el).not.toBeNull();
      expect(capped).toEqual([]);
    });
  }

  test("a screen under a sidebar item has the way back above its title: the item a link, the page only in the title", async () => {
    renderAt("/agents/new", signedIn);
    const heading = await screen.findByRole("heading", {
      level: 1,
      name: "새 에이전트",
    });
    await waitFor(() => expect(trails()).toHaveLength(1));
    const [trail] = trails();
    // Inside the page, not in the menu line.
    expect(document.getElementById("main")?.contains(trail ?? null)).toBe(true);
    expect(lineAbove(heading) === trail).toBe(true);
    expect(within(trail as HTMLElement).getAllByRole("listitem")).toHaveLength(
      1,
    );
    const back = within(trail as HTMLElement).getByRole("link", {
      name: "에이전트 관리",
    });
    expect(back.getAttribute("href")).toBe("/agents");
    expect(trail?.querySelector("[aria-current]")).toBeNull();
    expect(trail?.textContent).toBe("에이전트 관리");
  });

  test("only the current page's sidebar row is marked, and its icon inherits the text colour", async () => {
    renderAt("/agents/new", signedIn);
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    await waitFor(() =>
      expect(
        [...nav.querySelectorAll("a[aria-current=page]")].map(
          (link) => link.textContent,
        ),
      ).toEqual(["에이전트 관리"]),
    );
    const current = nav.querySelector("a[aria-current=page]");
    expect((current as HTMLElement).dataset.slot).toBe("app-nav-item");
    // The row colours its own icon; the icon carries no colour of its own.
    expect(current?.querySelector("svg")?.getAttribute("class")).not.toMatch(
      /text-/,
    );
  });

  // A settings row stands for every address under it, also one whose own
  // page the router has no exact link for; 일반 for its own address alone.
  for (const [path, marked] of [
    ["/settings/workspace/integrations/slack", "Slack"],
    ["/settings/workspace/login", "로그인"],
    ["/settings/workspace/", "일반"],
  ] as const) {
    test(`${path} marks the ${marked} row alone`, async () => {
      renderAt(path, signedIn);
      const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
      await waitFor(() =>
        expect(
          [...nav.querySelectorAll("a[aria-current=page]")].map(
            (link) => link.textContent,
          ),
        ).toEqual([marked]),
      );
    });
  }

  for (const path of [`/sessions/${FIRST}`, `/dm/${FIRST}`]) {
    test(`the chat at ${path.split("/")[1]} lays out the whole area itself`, async () => {
      renderAt(path, signedIn);
      await waitFor(() =>
        expect(contentColumn()?.dataset.slot).toBe("page-flush"),
      );
      const main = document.getElementById("main");
      expect(main?.className).not.toContain("p-4");
      expect(contentColumn()?.className).not.toContain("max-w-");
    });
  }

  // Skill versions and address requests, as the settings pages count them.
  const settingsWaiting = {
    "GET /v1/workspace/skills": () =>
      json(200, { items: [{ pending_count: 2 }] }),
    "GET /v1/workspace/egress-allow-requests": () =>
      json(200, { items: [], next_cursor: null, open_count: 1 }),
  };

  test("an owner's badges count what only an owner can settle, and never another's session waiting for an answer", async () => {
    renderAt(
      "/",
      {
        ...signedIn,
        ...settingsWaiting,
        [AGENT_COUNTS]: agentsWithoutManager(2),
        [WAITING_SESSIONS]: () =>
          json(200, { items: [waiting(FIRST)], next_cursor: null }),
      },
      "ko",
      "warn",
    );
    const agents = await screen.findByRole("link", agentsRow(2));
    expect(agents.getAttribute("href")).toBe("/agents");
    const settings = await screen.findByRole("link", {
      name: /^워크스페이스 설정 .*열린 주소 요청 1개$/,
    });
    await waitFor(() =>
      expect(
        settings.querySelector("[data-slot=item-count]")?.textContent,
      ).toBe("3"),
    );
    expect(screen.getByRole("link", { name: "세션 관리" }).textContent).toBe(
      "세션 관리",
    );
  });

  // The counts answer a member who may list agents, so the row has to know
  // that the member cannot act on what they say.
  test("[보안] a member's rows have no badge, and ask for none", async () => {
    const { api } = renderAt(
      "/sessions",
      {
        "GET /v1/auth/me": () => json(200, memberMe()),
        ...settingsWaiting,
        [AGENT_COUNTS]: agentsWithoutManager(2),
      },
      "ko",
      "warn",
    );
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    await within(nav).findByRole("link", { name: "에이전트 관리" });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(nav.querySelectorAll("[data-slot=item-count]")).toHaveLength(0);
    expect(
      api.calls.filter((call) =>
        [
          "/v1/agents/counts",
          "/v1/workspace/skills",
          "/v1/workspace/egress-allow-requests",
        ].includes(call.path),
      ),
    ).toHaveLength(0);
  });

  test("retry on the shell's error screen asks who is signed in again", async () => {
    let failures = 1;
    const { api } = renderAt("/", {
      "GET /v1/auth/me": () =>
        failures-- > 0
          ? json(500, { error: { code: "INTERNAL" } })
          : json(200, me()),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "다시 시도" }));
    expect(await screen.findByRole("heading", { name: "현황" })).toBeDefined();
    // Only the reads: a console opening in ko with no saved language also saves ko.
    expect(
      api.calls.filter(
        (call) => call.method === "GET" && call.path === "/v1/auth/me",
      ),
    ).toHaveLength(2);
  });

  test("a count that fails to read again takes its badge away", async () => {
    let answer = agentsWithoutManager(1);
    const { services } = renderAt("/", {
      ...signedIn,
      [AGENT_COUNTS]: () => answer(),
    });
    await screen.findByRole("link", agentsRow(1));
    answer = () => json(500, { error: { code: "INTERNAL" } });
    await services.queryClient.invalidateQueries({
      queryKey: keys.agentCounts,
    });
    expect(
      (await screen.findByRole("link", { name: "에이전트 관리" })).textContent,
    ).toBe("에이전트 관리");
  });

  test("the account menu holds personal settings, linked accounts, language, theme, keys and logout", async () => {
    renderAt("/", signedIn);
    const region = await screen.findByRole("region", { name: "사용자 메뉴" });
    const trigger = within(region).getByRole("button", {
      name: "Owner · 오너",
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryAllByRole("combobox")).toHaveLength(0);

    const user = await setupUser();
    await user.click(trigger);
    const menu = screen.getByRole("menu", {
      name: "Owner · 오너",
    });
    expect(within(menu).getByText("owner@example.com")).toBeDefined();
    expect(within(menu).getByText("오너 · Acme")).toBeDefined();
    // Each submenu item shows its current value after the label.
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "모든 팀 보기",
      "내 계정",
      "연동 계정",
      "언어한국어",
      "테마시스템 설정",
      "개인 API 키",
      "Werft 문서(새 탭에서 열림)",
      "로그아웃",
    ]);

    await user.click(within(menu).getByRole("menuitem", { name: /^테마/ }));
    await user.click(
      within(screen.getByRole("menu", { name: /^테마/ })).getByRole(
        "menuitemradio",
        { name: "어둡게" },
      ),
    );
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(screen.queryByRole("menu", { name: /^테마/ })).toBeNull();
    const themeItem = within(menu).getByRole("menuitem", { name: /^테마/ });
    expect(themeItem.textContent).toBe("테마어둡게");
    await user.click(themeItem);
    expect(
      within(screen.getByRole("menu", { name: /^테마/ }))
        .getByRole("menuitemradio", { name: "어둡게" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    await user.click(
      within(screen.getByRole("menu", { name: /^테마/ })).getByRole(
        "menuitemradio",
        { name: "시스템 설정" },
      ),
    );
    expect(document.documentElement.dataset.theme).toBeUndefined();

    await user.click(within(menu).getByRole("menuitem", { name: /^언어/ }));
    const languages = screen.getByRole("menu", { name: /^언어/ });
    expect(
      within(languages)
        .getAllByRole("menuitemradio")
        .map((item) => item.textContent),
    ).toEqual(["한국어", "日本語", "English"]);
    await user.click(
      within(languages).getByRole("menuitemradio", { name: "English" }),
    );
    expect(
      await screen.findByRole("menuitem", { name: /^Language/ }),
    ).toBeDefined();
  });

  test("the docs item opens the public site in the console's language", async () => {
    renderAt("/", signedIn);
    const region = await screen.findByRole("region", { name: "사용자 메뉴" });
    const user = await setupUser();
    await user.click(within(region).getByRole("button", { name: /Owner/ }));

    const docs = screen.getByRole("menuitem", { name: /^Werft 문서/ });
    expect(docs.getAttribute("href")).toBe(
      "https://jeongjaesoon.github.io/werft/ko/",
    );
    expect(docs.getAttribute("target")).toBe("_blank");
    expect(docs.getAttribute("rel")).toBe("noopener noreferrer");

    await user.click(screen.getByRole("menuitem", { name: /^언어/ }));
    await user.click(screen.getByRole("menuitemradio", { name: "English" }));
    expect(
      (
        await screen.findByRole("menuitem", { name: /^Werft docs/ })
      ).getAttribute("href"),
    ).toBe("https://jeongjaesoon.github.io/werft/en/");

    await user.click(screen.getByRole("menuitem", { name: /^Language/ }));
    await user.click(screen.getByRole("menuitemradio", { name: "日本語" }));
    expect(
      (
        await screen.findByRole("menuitem", { name: /^Werft ドキュメント/ })
      ).getAttribute("href"),
    ).toBe("https://jeongjaesoon.github.io/werft/ja/");
  });

  test("the docs item is reached by arrow keys and hands focus back to the person's row", async () => {
    renderAt("/", signedIn);
    const region = await screen.findByRole("region", { name: "사용자 메뉴" });
    const user = await setupUser();
    const row = within(region).getByRole("button", { name: /Owner/ });
    row.focus();
    await user.keyboard("{ArrowDown}");
    // The first item has focus; up wraps to logout, up again is the docs item.
    await user.keyboard("{ArrowUp}{ArrowUp}");
    const docs = screen.getByRole("menuitem", { name: /^Werft 문서/ });
    expect(document.activeElement === docs).toBe(true);

    await user.click(docs);
    // Not toBeNull(): Bun passes it for an element that is still there.
    expect(screen.queryByRole("menu") === null).toBe(true);
    expect(document.activeElement === row).toBe(true);
  });

  test("following a link in the account menu puts focus on the page", async () => {
    const { history } = renderAt("/", signedIn);
    const region = await screen.findByRole("region", { name: "사용자 메뉴" });
    const user = await setupUser();
    await user.click(within(region).getByRole("button", { name: /Owner/ }));
    await user.click(screen.getByRole("menuitem", { name: "내 계정" }));
    expect(history.location.pathname).toBe("/account");
    expect(screen.queryByRole("menu")).toBeNull();
    const title = await screen.findByRole("heading", {
      level: 1,
      name: "내 계정",
    });
    await waitFor(() => expect(document.activeElement === title).toBe(true));
  });

  // happy-dom has no layout; the width at 390px is measured in the browser.
  test("below md the account menu spans the whole foot and opens under it", async () => {
    renderAt("/", signedIn);
    const region = await screen.findByRole("region", { name: "사용자 메뉴" });
    const user = await setupUser();
    await user.click(within(region).getByRole("button", { name: /Owner/ }));
    const menu = screen.getByRole("menu", { name: /Owner/ });
    expect(menu.classList.contains("inset-x-0")).toBe(true);
    let anchor = menu.parentElement;
    while (anchor && !anchor.classList.contains("max-md:relative")) {
      anchor = anchor.parentElement;
    }
    expect(anchor?.contains(region)).toBe(true);
    expect(anchor).not.toBe(region);
    expect(anchor?.dataset.slot).toBe("app-nav-foot");
    // Under the foot, not over it: the work side's one row leaves no room
    // above, and what opens past the screen's top cannot be scrolled to.
    const classes = menu.className.split(" ");
    expect(classes).toContain("top-full");
    expect(classes).not.toContain("bottom-full");
    expect(classes).toContain("md:top-auto");
    expect(classes).toContain("md:bottom-11");
  });

  // The sidebar cuts what passes its edge while it folds. The menu is wider
  // than the folded sidebar and its submenus open beside it, so from md it
  // hangs from the box around the sidebar: nothing between the two may be
  // positioned, or the menu would be cut with the rest.
  test("from md the account menu hangs from the box around the sidebar, not from inside it", async () => {
    renderAt("/", signedIn);
    const region = await screen.findByRole("region", { name: "사용자 메뉴" });
    const user = await setupUser();
    await user.click(within(region).getByRole("button", { name: /Owner/ }));
    const menu = screen.getByRole("menu", { name: /Owner/ });
    const box = appSidebar().parentElement as HTMLElement;
    expect(box.className.split(" ")).toContain("md:sticky");
    // Over a page's own sticky bars (z-10), which come later in the document.
    expect(box.className.split(" ")).toContain("md:z-20");
    const positioned: string[] = [];
    for (let el = menu.parentElement; el && el !== box; el = el.parentElement) {
      if (
        /(^|\s)((md|lg|xl|2xl):)?(relative|absolute|sticky|fixed)(\s|$)/.test(
          el.className,
        )
      )
        positioned.push(el.className);
    }
    expect(positioned).toEqual([]);
    const classes = appSidebar().className.split(" ");
    expect(classes).toContain("overflow-hidden");
    expect(classes).not.toContain("md:overflow-visible");
    expect(classes).not.toContain("overflow-visible");
  });

  test("the box around the sidebar is no landmark and no stop: Tab runs head, switch, search, rows, person", async () => {
    renderAt("/", signedIn);
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    await waitFor(() =>
      expect(within(nav).getAllByRole("link")).toHaveLength(9),
    );
    const box = appSidebar().parentElement as HTMLElement;
    expect(box.tagName).toBe("DIV");
    expect(box.getAttributeNames()).toEqual(["class"]);
    expect([...box.children]).toEqual([appSidebar()]);
    // One list of links for the whole shell, inside the sidebar.
    expect(screen.getAllByRole("navigation")).toEqual([nav]);
    expect(appSidebar().contains(nav)).toBe(true);
    expect(appSidebar().getAttribute("role")).toBeNull();

    const user = await setupUser();
    screen.getByRole("button", { name: "사이드바 접기" }).focus();
    const stops = ["사이드바 접기"];
    for (let stop = 0; stop < 13; stop++) {
      await user.tab();
      const active = document.activeElement as HTMLElement;
      expect(box.contains(active)).toBe(true);
      stops.push(active.textContent ?? "");
    }
    expect(stops).toEqual([
      "사이드바 접기",
      "업무",
      "관리",
      // The key hint is hidden from screen readers but is the row's text.
      "검색Ctrl K",
      "현황",
      "에이전트 관리",
      "세션 관리",
      "사용량",
      "성과",
      "멤버",
      "팀",
      "패키지 보안",
      "워크스페이스 설정",
      "OWOwner · 오너",
    ]);
  });

  test("the account menu works from the keyboard", async () => {
    renderAt("/", signedIn);
    const region = await screen.findByRole("region", { name: "사용자 메뉴" });
    const trigger = within(region).getByRole("button", { name: /Owner/ });
    const user = await setupUser();
    trigger.focus();
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement?.textContent).toBe("모든 팀 보기");
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("내 계정");
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowRight}");
    expect(document.activeElement?.textContent).toBe("한국어");
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("日本語");
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("English");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu", { name: /^언어/ })).toBeNull();
    expect(document.activeElement?.textContent).toBe("언어한국어");
    await user.keyboard("{ArrowDown}{ArrowRight}");
    expect(document.activeElement?.textContent).toBe("시스템 설정");
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement?.textContent).toBe("테마시스템 설정");
    await user.keyboard("{End}");
    expect(document.activeElement?.textContent).toBe("로그아웃");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement === trigger).toBe(true);

    await user.click(trigger);
    await user.click(screen.getByRole("link", { name: "멤버" }));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  test("a stored theme applies on the next load", async () => {
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    renderAt("/login", {});
    await screen.findByRole("heading", { name: "로그인" });
    expect(document.documentElement.dataset.theme).toBe("light");
  });
});

describe("folding the sidebar", () => {
  afterEach(() => setViewport({ width: 1440, height: 900 }));

  const foldButtons = () =>
    screen.queryAllByRole("button", { name: /^사이드바 (접기|펼치기)$/ });

  test("the fold button folds and opens it, and the choice is stored", async () => {
    renderAt("/", signedIn);
    const fold = await screen.findByRole("button", { name: "사이드바 접기" });
    expect(appSidebar().dataset.collapsed).toBe("false");
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    const user = await setupUser();
    await user.click(fold);
    expect(appSidebar().dataset.collapsed).toBe("true");
    expect(localStorage.getItem(SIDEBAR_FOLD_STORAGE_KEY)).toBe("folded");
    const open = screen.getByRole("button", { name: "사이드바 펼치기" });
    expect(open.getAttribute("aria-expanded")).toBe("false");
    await user.click(open);
    expect(appSidebar().dataset.collapsed).toBe("false");
    expect(localStorage.getItem(SIDEBAR_FOLD_STORAGE_KEY)).toBe("open");
  });

  test("a stored fold applies on the next load", async () => {
    localStorage.setItem(SIDEBAR_FOLD_STORAGE_KEY, "folded");
    renderAt("/", signedIn);
    await screen.findByRole("button", { name: "사이드바 펼치기" });
    expect(appSidebar().dataset.collapsed).toBe("true");
  });

  test("at 1279 wide it is folded whatever was chosen, with no fold button", async () => {
    localStorage.setItem(SIDEBAR_FOLD_STORAGE_KEY, "open");
    setViewport({ width: 1279, height: 900 });
    renderAt("/", signedIn);
    await screen.findByRole("navigation", { name: "주요 메뉴" });
    expect(appSidebar().dataset.collapsed).toBe("true");
    expect(foldButtons()).toHaveLength(0);
  });

  test("at 1280 wide it follows the choice", async () => {
    setViewport({ width: 1280, height: 900 });
    renderAt("/", signedIn);
    await screen.findByRole("button", { name: "사이드바 접기" });
    expect(appSidebar().dataset.collapsed).toBe("false");
  });

  test("at 767 wide the phone's lines stand in for it: never folded, never opened, no fold button", async () => {
    localStorage.setItem(SIDEBAR_FOLD_STORAGE_KEY, "folded");
    setViewport({ width: 767, height: 900 });
    renderAt("/", signedIn);
    await screen.findByRole("navigation", { name: "탭 메뉴" });
    expect(appSidebar().dataset.collapsed).toBe("false");
    expect(appSidebar().dataset.open).toBe("false");
    expect(foldButtons()).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /^메뉴/ })).toBeNull();
  });

  // The phone's lines are left out of the document from md, not hidden: the
  // tabs would repeat the sidebar's rows by name.
  for (const width of [768, 1023]) {
    test(`at ${width} wide the phone's header and tab line are not in the document`, async () => {
      setViewport({ width, height: 900 });
      renderAt("/", signedIn);
      await screen.findByRole("navigation", { name: "주요 메뉴" });
      expect(document.querySelector('[data-slot="phone-header"]')).toBeNull();
      expect(document.querySelector('[data-slot="phone-tab-bar"]')).toBeNull();
      expect(screen.queryByRole("navigation", { name: "탭 메뉴" })).toBeNull();
    });
  }

  // A write can be refused (a full or blocked store) while the old choice
  // still reads back: the button must not go dead.
  test("a choice the browser refuses to keep still folds this page", async () => {
    localStorage.setItem(SIDEBAR_FOLD_STORAGE_KEY, "open");
    renderAt("/", signedIn);
    const fold = await screen.findByRole("button", { name: "사이드바 접기" });
    // happy-dom's store keeps its own setItem whatever is assigned over it,
    // so the whole store is swapped for one that reads and refuses to write.
    const store = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    if (!store) throw new Error("no localStorage to swap");
    let refused = 0;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: () => "open",
        setItem: () => {
          refused += 1;
          throw new Error("the store is full");
        },
      },
    });
    const user = await setupUser();
    try {
      await user.click(fold);
      expect(refused).toBe(1);
      expect(appSidebar().dataset.collapsed).toBe("true");
    } finally {
      Object.defineProperty(globalThis, "localStorage", store);
    }
    expect(localStorage.getItem(SIDEBAR_FOLD_STORAGE_KEY)).toBe("open");
    // Once a write goes through, what is stored is the choice again.
    await user.click(screen.getByRole("button", { name: "사이드바 펼치기" }));
    expect(appSidebar().dataset.collapsed).toBe("false");
    expect(localStorage.getItem(SIDEBAR_FOLD_STORAGE_KEY)).toBe("open");
  });

  // Folded, every icon stands on one vertical line. The part centres what
  // is a row's own first child (16px icons as they are, the 24px avatar
  // moved 4 left), so each must be exactly that. The x itself is measured in
  // a browser; happy-dom has no layout.
  test("folded, each row's icon and the person's avatar are the row's own first child", async () => {
    localStorage.setItem(SIDEBAR_FOLD_STORAGE_KEY, "folded");
    renderAt("/", {
      ...signedIn,
      [AGENT_COUNTS]: agentsWithoutManager(1),
    });
    const agents = await screen.findByRole("link", agentsRow(1));
    const sidebar = appSidebar();
    expect(sidebar.dataset.collapsed).toBe("true");
    const nav = within(sidebar).getByRole("navigation", { name: "주요 메뉴" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => link.firstElementChild?.tagName.toLowerCase()),
    ).toEqual(Array(9).fill("svg"));
    const region = within(sidebar).getByRole("region", { name: "사용자 메뉴" });
    const person = within(region).getByRole("button", {
      name: "Owner · 오너",
    });
    expect((person.firstElementChild as HTMLElement).dataset.slot).toBe(
      "avatar",
    );
    // The foot is the avatar's row alone: no bell for what waits. The
    // agents row says it, as a small count on its icon.
    expect(region.parentElement?.children).toHaveLength(1);
    expect(
      within(region.parentElement as HTMLElement).queryAllByRole("link"),
    ).toHaveLength(0);
    expect(agents.querySelector('[data-slot="item-count"]')?.textContent).toBe(
      "1",
    );
    expect(nav.querySelectorAll("[aria-expanded]")).toHaveLength(0);
  });
});

describe("my teams in the account menu", () => {
  // The list comes by name from the server.
  const myTeams = (...names: string[]) =>
    names.map((name, index) => ({
      id: crypto.randomUUID(),
      name,
      role: index === 1 ? "manager" : "member",
    }));
  const withTeams = (items: readonly { id: string }[]) => ({
    ...signedIn,
    "GET /v1/my-teams": () => json(200, { items, next_cursor: null }),
  });
  const openMenu = async () => {
    const region = await screen.findByRole("region", { name: "사용자 메뉴" });
    const user = await setupUser();
    await user.click(within(region).getByRole("button", { name: /Owner/ }));
    return { user, menu: screen.getByRole("menu", { name: /Owner/ }) };
  };
  const items = (menu: HTMLElement) =>
    within(menu)
      .getAllByRole("menuitem")
      .map((item) => [item.textContent, item.getAttribute("href")]);
  // What the menu held before teams came to it, all still there.
  const ACCOUNT_ITEMS = [
    ["내 계정", "/account"],
    ["연동 계정", "/account#linked-accounts"],
    ["언어한국어", null],
    ["테마시스템 설정", null],
    ["개인 API 키", "/account#api-keys"],
    ["Werft 문서(새 탭에서 열림)", "https://jeongjaesoon.github.io/werft/ko/"],
    ["로그아웃", null],
  ];

  test("from the fourth team on, the menu names three and counts the rest", async () => {
    const teams = myTeams("고객지원 팀", "문서 팀", "플랫폼 팀", "회계 팀");
    renderAt("/", withTeams(teams));
    const { menu } = await openMenu();
    await waitFor(() =>
      expect(items(menu)).toEqual([
        ["고객지원 팀 · 팀 멤버", `/teams?team=${teams[0]?.id}`],
        ["문서 팀 · 팀 관리자", `/teams?team=${teams[1]?.id}`],
        ["플랫폼 팀 · 팀 멤버", `/teams?team=${teams[2]?.id}`],
        ["내 팀 1개 더", "/teams"],
        ["모든 팀 보기", "/teams"],
        ...ACCOUNT_ITEMS,
      ]),
    );
    expect(within(menu).getByRole("group", { name: "내 팀 4" })).toBeDefined();
  });

  test("my teams are read when the menu opens, not on every page", async () => {
    // Not the home page: it shows my teams itself.
    const { api } = renderAt("/agents", withTeams(myTeams("고객지원 팀")));
    await screen.findByRole("heading", { level: 1, name: "에이전트 관리" });
    const read = () => api.calls.some((call) => call.path === "/v1/my-teams");
    expect(read()).toBe(false);
    const { menu } = await openMenu();
    await within(menu).findByRole("menuitem", {
      name: "고객지원 팀 · 팀 멤버",
    });
    expect(read()).toBe(true);
  });

  test("three teams are all named, with nothing more, and every team is counted", async () => {
    const teams = myTeams("고객지원 팀", "문서 팀", "플랫폼 팀");
    renderAt("/", {
      ...withTeams(teams),
      // Five in the workspace, two of them not mine.
      "GET /v1/teams": () =>
        json(200, {
          items: [...teams, ...myTeams("회계 팀", "보안 팀")].map(
            ({ id, name }) => ({
              id,
              name,
              workspace_id: crypto.randomUUID(),
              member_count: 1,
              created_by: crypto.randomUUID(),
              created_at: "2026-12-01T00:00:00.000Z",
              revision: 1,
            }),
          ),
          next_cursor: null,
        }),
    });
    const { menu } = await openMenu();
    await waitFor(() =>
      expect(items(menu)).toEqual([
        ["고객지원 팀 · 팀 멤버", `/teams?team=${teams[0]?.id}`],
        ["문서 팀 · 팀 관리자", `/teams?team=${teams[1]?.id}`],
        ["플랫폼 팀 · 팀 멤버", `/teams?team=${teams[2]?.id}`],
        ["모든 팀 보기 · 5", "/teams"],
        ...ACCOUNT_ITEMS,
      ]),
    );
    expect(within(menu).getByRole("group", { name: "내 팀 3" })).toBeDefined();
  });

  test("no team says so, and every team is still a click away", async () => {
    renderAt("/", withTeams([]));
    const { menu } = await openMenu();
    const group = await within(menu).findByRole("group", { name: "내 팀 0" });
    expect(within(group).getByText("아직 속한 팀이 없습니다")).toBeDefined();
    expect(items(menu)).toEqual([["모든 팀 보기", "/teams"], ...ACCOUNT_ITEMS]);
  });

  test("the folded sidebar opens the same menu", async () => {
    localStorage.setItem(SIDEBAR_FOLD_STORAGE_KEY, "folded");
    const teams = myTeams("고객지원 팀", "문서 팀", "플랫폼 팀", "회계 팀");
    renderAt("/", withTeams(teams));
    await waitFor(() => expect(appSidebar().dataset.collapsed).toBe("true"));
    const { menu } = await openMenu();
    await waitFor(() =>
      expect(items(menu).map(([text]) => text)).toEqual([
        "고객지원 팀 · 팀 멤버",
        "문서 팀 · 팀 관리자",
        "플랫폼 팀 · 팀 멤버",
        "내 팀 1개 더",
        "모든 팀 보기",
        ...ACCOUNT_ITEMS.map(([text]) => text),
      ]),
    );
  });

  test("a team in the menu opens the team page, the team picked", async () => {
    const teams = myTeams("고객지원 팀");
    const { history } = renderAt("/agents", {
      ...withTeams(teams),
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const { user, menu } = await openMenu();
    await user.click(
      await within(menu).findByRole("menuitem", {
        name: "고객지원 팀 · 팀 멤버",
      }),
    );
    expect(history.location.pathname).toBe("/teams");
    expect(history.location.search).toBe(`?team=${teams[0]?.id}`);
    expect(screen.queryByRole("menu")).toBeNull();
    await screen.findByRole("heading", { level: 1, name: "팀" });
    expect(pressed()).toEqual([
      ["업무", "true"],
      ["관리", "false"],
    ]);
  });
});

describe("focus after a page change", () => {
  test("the title it lands on draws no ring, a Tab stop still does", async () => {
    const style = document.createElement("style");
    const css = await Bun.file(
      new URL("../styles.css", import.meta.url),
    ).text();
    // Only the ring rules: happy-dom cannot read the whole Tailwind sheet, nor
    // the token the ring's color comes from.
    const rings = css.match(/^[^\s/@}][^{}]*:focus-visible[^{}]*\{[^}]*\}/gm);
    style.textContent = (rings?.join("\n") ?? "").replace(
      /var\(.*?\)/g,
      "blue",
    );
    // happy-dom keeps a computed style across a focus change; a new attribute
    // drops it.
    let reads = 0;
    const outlineOf = (element: Element) => {
      element.setAttribute("data-read", String(reads++));
      return getComputedStyle(element).outlineStyle;
    };
    renderAt("/", signedIn);
    document.head.append(style);
    try {
      const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
      const user = await setupUser();
      const link = within(nav).getByRole("link", { name: "에이전트 관리" });
      link.focus();
      expect(outlineOf(link)).toBe("solid");
      await user.click(link);
      const title = await screen.findByRole("heading", {
        level: 1,
        name: "에이전트 관리",
      });
      await waitFor(() => expect(document.activeElement === title).toBe(true));
      expect(outlineOf(title)).toBe("none");
      // The rest of what code focuses: <main>, a section or step title, and a
      // name inside a page title.
      const made = (tag: string, parent: Element) => {
        const element = parent.appendChild(document.createElement(tag));
        element.tabIndex = -1;
        return element;
      };
      for (const element of [
        screen.getByRole("main"),
        made("h2", document.body),
        made("h3", document.body),
        made("span", title),
      ]) {
        element.focus();
        expect([element.tagName, outlineOf(element)]).toEqual([
          element.tagName,
          "none",
        ]);
      }
    } finally {
      style.remove();
    }
  });

  test("a sidebar link puts focus on the next page's title", async () => {
    renderAt("/", signedIn);
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    const user = await setupUser();
    await user.click(within(nav).getByRole("link", { name: "에이전트 관리" }));
    const title = await screen.findByRole("heading", {
      level: 1,
      name: "에이전트 관리",
    });
    await waitFor(() => expect(document.activeElement === title).toBe(true));
    expect(title.getAttribute("tabindex")).toBe("-1");
  });

  test("logging out puts focus on the login title", async () => {
    let out = false;
    renderAt("/", {
      "GET /v1/auth/me": () =>
        out
          ? apiError(401, "UNAUTHORIZED", "Authentication is required")
          : json(200, me()),
      "POST /v1/auth/logout": () => {
        out = true;
        return new Response(null, { status: 204 });
      },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", {
        name: "Owner · 오너",
      }),
    );
    await user.click(screen.getByRole("menuitem", { name: "로그아웃" }));
    const title = await screen.findByRole("heading", {
      level: 1,
      name: "로그인",
    });
    await waitFor(() => expect(document.activeElement === title).toBe(true));
  });

  describe("the login screen after a logout shows the sign-in methods the server has now", () => {
    const GOOGLE = {
      id: "5b0c7e2a-9d41-4f6b-8a3e-7c1d2e3f4a5b",
      display_name: "Google",
    };
    const signedInWith = (methods: () => unknown) => {
      let out = false;
      renderAt("/", {
        "GET /v1/auth/me": () =>
          out
            ? apiError(401, "UNAUTHORIZED", "Authentication is required")
            : json(200, me()),
        "POST /v1/auth/login": () => {
          out = false;
          return json(200, {
            user_id: me().user?.id,
            workspace_id: me().workspace?.id,
            role: "owner",
            scopes: me().scopes,
            expires_at: "2026-10-12T00:00:00.000Z",
          });
        },
        "POST /v1/auth/logout": () => {
          out = true;
          return new Response(null, { status: 204 });
        },
        "GET /v1/auth/login-methods": () => json(200, methods()),
      });
    };
    const logOut = async () => {
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", {
          name: "Owner · 오너",
        }),
      );
      await user.click(screen.getByRole("menuitem", { name: "로그아웃" }));
      await screen.findByText("로그아웃했습니다.");
    };
    const logOutWith = async (methods: () => unknown) => {
      signedInWith(methods);
      await logOut();
    };

    test("a provider turned on in this tab has its button", async () => {
      await logOutWith(() => ({ password: "on", providers: [GOOGLE] }));
      expect(
        await screen.findByRole("button", { name: "Google 계정으로 로그인" }),
      ).toBeDefined();
    });

    test("passwords closed in this tab put the provider first and the form behind a button", async () => {
      await logOutWith(() => ({
        password: "emergency_only",
        providers: [GOOGLE],
      }));
      await screen.findByRole("region", { name: "SSO 로그인" });
      expect(screen.getByRole("button", { name: "비상 로그인" })).toBeDefined();
      expect(screen.queryByRole("textbox", { name: "이메일" }) === null).toBe(
        true,
      );
    });

    // Another provider stays on: a cancelled read also draws no Google button,
    // only the server's answer draws the one left.
    test("a provider turned off in this tab loses its button", async () => {
      const OKTA = {
        id: "9e2f4c1a-7b3d-4e8f-a6c5-1d2e3f4a5b6c",
        display_name: "Okta",
      };
      let on = true;
      await logOutWith(() => ({
        password: "on",
        providers: on ? [GOOGLE, OKTA] : [OKTA],
      }));
      await screen.findByRole("button", { name: "Google 계정으로 로그인" });
      const user = await setupUser();
      await user.type(screen.getByLabelText("이메일"), "owner@example.com");
      await user.type(screen.getByLabelText("비밀번호"), "pw");
      await user.click(screen.getByRole("button", { name: "로그인" }));
      await screen.findByRole("heading", { level: 1, name: "현황" });
      on = false;
      await logOut();
      await screen.findByRole("button", { name: "Okta 계정으로 로그인" });
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Google 계정으로 로그인" }) ===
            null,
        ).toBe(true),
      );
    });
  });

  test("the first page leaves focus where the browser put it", async () => {
    renderAt("/agents", signedIn);
    await screen.findByRole("heading", { level: 1, name: "에이전트 관리" });
    await screen.findByRole("navigation", { name: "주요 메뉴" });
    expect(document.activeElement?.tagName).toBe("BODY");
  });

  test("a status tab, a change of search alone, keeps focus on the tab", async () => {
    const { history } = renderAt("/sessions", signedIn);
    await screen.findByRole("heading", { level: 1, name: "세션 관리" });
    const user = await setupUser();
    const look = screen.getByRole("tab", { name: "확인 필요" });
    await user.click(look);
    await waitFor(() =>
      expect(look.getAttribute("aria-selected")).toBe("true"),
    );
    expect(history.location.search).toBe("?status=needs_look");
    expect(document.activeElement === look).toBe(true);
  });

  test("focus taken while a redirect is decided stays there", async () => {
    let hold: Promise<Response> | null = null;
    let release = () => {};
    const { api, history } = renderAt("/agents", {
      "GET /v1/auth/me": () => hold ?? json(200, me()),
    });
    await screen.findByRole("heading", { level: 1, name: "에이전트 관리" });
    hold = new Promise((resolve) => {
      release = () => resolve(json(200, me()));
    });
    const asked = api.calls.length;
    // A live session on /login goes on to the home page.
    const going = history.push("/login");
    await waitFor(() =>
      expect(
        api.calls.slice(asked).some((call) => call.path === "/v1/auth/me"),
      ).toBe(true),
    );
    const toggle = screen.getByRole("button", { name: "사이드바 접기" });
    toggle.focus();
    release();
    await going;
    await screen.findByRole("heading", { level: 1, name: "현황" });
    await waitFor(() => expect(history.location.pathname).toBe("/"));
    expect(document.activeElement === toggle).toBe(true);
  });

  test("a second link followed while the first page loads still moves focus", async () => {
    let hold: Promise<Response> | null = null;
    const { api, history } = renderAt("/", {
      "GET /v1/auth/me": () => hold ?? json(200, me()),
    });
    await screen.findByRole("heading", { level: 1, name: "현황" });
    // The /login check never answers; the sidebar link replaces it.
    hold = new Promise(() => {});
    const asked = api.calls.length;
    void history.push("/login");
    await waitFor(() =>
      expect(
        api.calls.slice(asked).some((call) => call.path === "/v1/auth/me"),
      ).toBe(true),
    );
    hold = null;
    const nav = screen.getByRole("navigation", { name: "주요 메뉴" });
    const user = await setupUser();
    await user.click(within(nav).getByRole("link", { name: "에이전트 관리" }));
    const title = await screen.findByRole("heading", {
      level: 1,
      name: "에이전트 관리",
    });
    await waitFor(() => expect(document.activeElement === title).toBe(true));
  });

  test("back from an open account menu leaves focus in the menu", async () => {
    const { history } = renderAt("/agents", signedIn);
    await screen.findByRole("heading", { level: 1, name: "에이전트 관리" });
    await history.push("/achievements");
    await screen.findByRole("heading", { level: 1, name: "성과" });
    const region = screen.getByRole("region", { name: "사용자 메뉴" });
    const user = await setupUser();
    within(region).getByRole("button", { name: /Owner/ }).focus();
    await user.keyboard("{ArrowUp}");
    const item = screen.getByRole("menuitem", { name: "모든 팀 보기" });
    expect(document.activeElement === item).toBe(true);
    history.back();
    await screen.findByRole("heading", { level: 1, name: "에이전트 관리" });
    expect(document.activeElement === item).toBe(true);
  });

  test("focus taken while the page changes stays there", async () => {
    const { history } = renderAt("/", signedIn);
    await screen.findByRole("heading", { level: 1, name: "현황" });
    const toggle = screen.getByRole("button", { name: "사이드바 접기" });
    const going = history.push("/agents");
    toggle.focus();
    await going;
    await screen.findByRole("heading", { level: 1, name: "에이전트 관리" });
    expect(document.activeElement === toggle).toBe(true);
  });
});

describe("who the cache belongs to", () => {
  const MATE_ID = "7e8f9a0b-1c2d-4e3f-8a4b-5c6d7e8f9a0b";
  const mate = () => {
    // An owner too: a member's sidebar has no badge a leftover could show.
    const base = me();
    return {
      ...base,
      principal: { ...base.principal, id: MATE_ID },
      user: {
        id: MATE_ID,
        email: "mate@example.com",
        display_name: "Mate",
        locale: null,
      },
    };
  };
  const MATE_SCOPE = { actor: `user:${MATE_ID}`, workspace: WORKSPACE_ID };
  const SIGN_IN_KEYS = [["me"], ["me", "optional"], ["login-methods"]].map(
    (key) => JSON.stringify(key),
  );
  /** Every cached key but the ones that find out who is signed in. */
  const scopedKeys = (services: ReturnType<typeof renderAt>["services"]) =>
    services.queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey)
      .filter((key) => !SIGN_IN_KEYS.includes(JSON.stringify(key)));
  const ownerWaiting = () =>
    json(200, { items: [waiting(FIRST)], next_cursor: null });

  test("every key a screen caches leads with who is signed in and the workspace", async () => {
    const { history, services } = renderAt("/", {
      ...signedIn,
      [AGENT_COUNTS]: agentsWithoutManager(1),
    });
    await screen.findByRole("link", agentsRow(1));
    // Unrouted reads fail, but their keys are cached all the same.
    for (const path of [
      "/sessions",
      "/agents",
      "/members",
      "/teams",
      "/operations",
      "/operations/tools",
      "/operations/usage",
      "/account",
      "/settings/workspace",
      "/settings/workspace/integrations/slack",
    ]) {
      await history.push(path);
      await waitFor(() => expect(history.location.pathname).toBe(path));
      // Long polls never settle; give the screen's reads a moment to start.
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const cached = scopedKeys(services);
    expect(cached.length).toBeGreaterThan(10);
    for (const key of cached) expect(key[0]).toEqual(SCOPE);
  });

  test("someone else signing in on the same browser never sees the last person's entries", async () => {
    let who: "owner" | "mate" = "owner";
    const { services } = renderAt("/", {
      "GET /v1/auth/me": () => json(200, who === "owner" ? me() : mate()),
      // Mate's own count never arrives, so only a leftover could show one.
      [AGENT_COUNTS]: () =>
        who === "owner"
          ? agentsWithoutManager(1)()
          : new Promise<Response>(() => {}),
    });
    await screen.findByRole("link", agentsRow(1));
    who = "mate";
    await services.queryClient.refetchQueries({ queryKey: ["me"] });
    await screen.findByRole("button", { name: /^Mate · / });
    await waitFor(() => {
      const cached = scopedKeys(services);
      expect(cached.length).toBeGreaterThan(0);
      for (const key of cached) expect(key[0]).toEqual(MATE_SCOPE);
    });
    expect(screen.queryByRole("link", agentsRow(1))).toBeNull();
  });

  test("a list that keeps its rows while it reloads drops the last person's rows when someone else signs in", async () => {
    let who: "owner" | "mate" = "owner";
    const { services } = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, who === "owner" ? me() : mate()),
      // Mate's own list never arrives, so only a leftover could show.
      "GET /v1/sessions": () =>
        who === "owner" ? ownerWaiting() : new Promise<Response>(() => {}),
    });
    await screen.findByRole("link", { name: `세션 열기: ${FIRST}` });
    who = "mate";
    await services.queryClient.refetchQueries({ queryKey: ["me"] });
    await screen.findByRole("button", { name: /^Mate · / });
    expect(
      screen.queryByRole("link", { name: `세션 열기: ${FIRST}` }),
    ).toBeNull();
  });

  test("after a logout the next person reads their own data, none of the last one's", async () => {
    let who: "owner" | "mate" | null = "owner";
    const { api, history, services } = renderAt("/", {
      "GET /v1/auth/me": () =>
        who === null
          ? apiError(401, "UNAUTHORIZED", "Authentication is required")
          : json(200, who === "owner" ? me() : mate()),
      "POST /v1/auth/logout": () => {
        who = null;
        return new Response(null, { status: 204 });
      },
      [AGENT_COUNTS]: () => agentsWithoutManager(who === "owner" ? 1 : 0)(),
    });
    await screen.findByRole("link", agentsRow(1));
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "Owner · 오너" }));
    await user.click(screen.getByRole("menuitem", { name: "로그아웃" }));
    await screen.findByText("로그아웃했습니다.");
    // Mate signs in elsewhere in this browser; the cookie is theirs now.
    who = "mate";
    await history.push("/");
    await screen.findByRole("button", { name: /^Mate · / });
    await screen.findByRole("heading", { name: "현황" });
    expect(
      api.calls.filter((call) => call.path === "/v1/agents/counts"),
    ).toHaveLength(2);
    const cached = scopedKeys(services);
    expect(cached.length).toBeGreaterThan(0);
    for (const key of cached) expect(key[0]).toEqual(MATE_SCOPE);
    expect(screen.queryByRole("link", agentsRow(1))).toBeNull();
  });
});
