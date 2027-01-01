import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  me,
  memberMe,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { overview } from "../test-support/fake-overview.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

afterEach(() => setViewport({ width: 1440, height: 900 }));

const section = (name: string) =>
  screen.getByRole("region", { name }) as HTMLElement;
const rows = (region: HTMLElement) =>
  within(region)
    .getAllByRole("listitem")
    .map((row) => {
      const link = row.querySelector("a");
      return [row.textContent, link?.getAttribute("href") ?? null];
    });

/** The rows the other tabs do not have. */
const menu = () => screen.getByRole("list", { name: "더보기" });

// Each with what it holds under its name.
const OWNER_ROWS = [
  ["현황할 일과 오늘 완료한 작업", "/"],
  ["사용량비용, 실행 현황, 도구, 에이전트 예산", "/operations/usage"],
  ["성과세션이 낸 결과와 그 비용", "/achievements"],
  ["워크스페이스 설정연결, 실행 환경, 권한, 감사 기록", "/more/settings"],
];

describe("More", () => {
  test("an owner sees the overview, the usage, the achievements and the settings, then the account: who (leading to it), logout", async () => {
    setViewport({ width: 390, height: 844 });
    renderAt("/more", { "GET /v1/auth/me": () => json(200, me()) });
    await screen.findByRole("heading", { level: 1, name: "더보기" });
    await waitFor(() => expect(rows(menu())).toEqual(OWNER_ROWS));
    // The teams are among the settings.
    expect(rows(section("내 계정"))).toEqual([
      ["OWOwnerowner@example.com오너", "/account"],
      ["로그아웃", null],
    ]);
  });

  test("the agents and the sessions, which a tab opens, are no rows of More", async () => {
    setViewport({ width: 390, height: 844 });
    renderAt("/more", { "GET /v1/auth/me": () => json(200, me()) });
    const main = within(await screen.findByRole("main"));
    await waitFor(() => expect(rows(menu())).toHaveLength(4));
    expect(main.queryByRole("link", { name: /에이전트$|세션$/ }) === null).toBe(
      true,
    );
    const bar = within(screen.getByRole("navigation", { name: "탭 메뉴" }));
    for (const [name, to] of [
      ["에이전트", "/agents"],
      ["세션", "/my-sessions"],
    ] as const)
      expect(bar.getByRole("link", { name }).getAttribute("href")).toBe(to);
  });

  test("the primary owner's own row says so, not owner", async () => {
    const who = me();
    renderAt("/more", {
      "GET /v1/auth/me": () =>
        json(200, { ...who, user: { ...who.user, primary_owner: true } }),
    });
    await screen.findByRole("heading", { level: 1, name: "더보기" });
    expect(rows(section("내 계정"))[0]).toEqual([
      "OWOwnerowner@example.com프라이머리 오너",
      "/account",
    ]);
  });

  // The same rows as the sidebar gives them: the overview is the owners',
  // the settings, members and teams among them, whoever's may change some.
  test("a member sees no admin-only row, and the teams with their account", async () => {
    renderAt("/more", { "GET /v1/auth/me": () => json(200, memberMe()) });
    await screen.findByRole("heading", { level: 1, name: "더보기" });
    await waitFor(() => expect(rows(menu())).toEqual(OWNER_ROWS.slice(1, 3)));
    expect(rows(section("내 계정"))).toEqual([
      ["OWOwnerowner@example.com멤버", "/account"],
      ["팀팀과 팀 멤버", "/teams"],
      ["로그아웃", null],
    ]);
    const account = within(section("내 계정"));
    expect(account.getAllByText("멤버")).toHaveLength(1);
    expect(account.getByText("멤버").closest("a")?.getAttribute("href")).toBe(
      "/account",
    );
  });

  test("the field on top opens the search dialog", async () => {
    setViewport({ width: 390, height: 844 });
    renderAt("/more", { "GET /v1/auth/me": () => json(200, me()) });
    const field = await screen.findByRole("button", {
      name: "에이전트, 세션, 화면, 설정 찾기",
    });
    const user = await setupUser();
    await user.click(field);
    expect(await screen.findByRole("dialog", { name: "검색" })).toBeTruthy();
  });

  // One key near its expiry: one to-do.
  const expiringKeys = () =>
    json(200, {
      items: [
        {
          id: randomUUID(),
          kind: "personal",
          name: "배포 키",
          workspace_id: WORKSPACE_ID,
          agent_id: null,
          created_by: USER_ID,
          created_by_user: null,
          scopes: ["sessions:read"],
          created_at: "2026-10-01T00:00:00.000Z",
          expires_at: new Date(Date.now() + 86_400_000).toISOString(),
          revoked_at: null,
          last_used_at: null,
          lifetime_applied_at: null,
        },
      ],
      next_cursor: null,
    });

  test("the overview row on more counts the to-dos", async () => {
    setViewport({ width: 390, height: 844 });
    renderAt("/more", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/api-keys": expiringKeys,
    });
    await screen.findByRole("heading", { level: 1, name: "더보기" });
    await waitFor(() =>
      expect(rows(menu())[0]).toEqual(["현황할 일과 오늘 완료한 작업 1", "/"]),
    );
  });

  test("a to-do read that failed leaves the count saying there may be more", async () => {
    setViewport({ width: 390, height: 844 });
    renderAt("/more", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/api-keys": expiringKeys,
      "GET /v1/workspace/skills": () => apiError(500, "INTERNAL", "boom"),
    });
    await screen.findByRole("heading", { level: 1, name: "더보기" });
    await waitFor(() =>
      expect(rows(menu())[0]?.[0]).toBe("현황할 일과 오늘 완료한 작업 1+"),
    );
  });

  test("the to-do count opens no waiting session", async () => {
    const { api } = renderAt("/more", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/overview": () =>
        json(
          200,
          overview({
            long_waits: {
              sessions: 40,
              oldest_at: "2026-12-19T00:00:00.000Z",
              people: [],
            },
          }),
        ),
    });
    await waitFor(() => expect(rows(menu())[0]?.[0]).toMatch(/ 1$/));
    expect(
      api.calls.filter((call) => call.path.startsWith("/v1/sessions/")),
    ).toEqual([]);
  });

  test("a row opens its page", async () => {
    const { history } = renderAt("/more", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const admin = await waitFor(menu);
    const user = await setupUser();
    await user.click(within(admin).getByRole("link", { name: /^성과/ }));
    await waitFor(() =>
      expect(history.location.pathname).toBe("/achievements"),
    );
  });

  test("the teams row opens the teams page, whose phone line says it and leads back to More", async () => {
    setViewport({ width: 390, height: 844 });
    const { history } = renderAt("/more", {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const account = await waitFor(() => section("내 계정"));
    const user = await setupUser();
    await user.click(within(account).getByRole("link", { name: /^팀/ }));
    await waitFor(() => expect(history.location.pathname).toBe("/teams"));
    const line = await waitFor(() => {
      const header = document.querySelector("[data-slot=phone-header]");
      if (!header) throw new Error("no phone header");
      return header as HTMLElement;
    });
    await waitFor(() =>
      expect(
        line.querySelector("[data-slot=phone-header-title]")?.textContent,
      ).toBe("팀"),
    );
    await user.click(within(line).getByRole("link", { name: "뒤로" }));
    await waitFor(() => expect(history.location.pathname).toBe("/more"));
  });

  test("logout signs out through the shell's one logout", async () => {
    let asked = 0;
    renderAt("/more", {
      "GET /v1/auth/me": () =>
        asked > 0
          ? apiError(401, "UNAUTHORIZED", "Authentication is required")
          : json(200, me()),
      "POST /v1/auth/logout": () => {
        asked += 1;
        return new Response(null, { status: 204 });
      },
    });
    const account = await waitFor(() => section("내 계정"));
    const user = await setupUser();
    await user.click(within(account).getByRole("button", { name: "로그아웃" }));
    await screen.findByRole("heading", { level: 1, name: "로그인" });
    expect(asked).toBe(1);
  });

  test("the settings row opens the phone's list of the settings pages, which leads back to More", async () => {
    setViewport({ width: 390, height: 844 });
    const { history } = renderAt("/more", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const admin = await waitFor(menu);
    const user = await setupUser();
    await user.click(
      within(admin).getByRole("link", { name: /^워크스페이스 설정/ }),
    );
    await waitFor(() =>
      expect(history.location.pathname).toBe("/more/settings"),
    );
    const line = await waitFor(
      () => document.querySelector('[data-slot="phone-header"]') as HTMLElement,
    );
    expect(
      line.querySelector('[data-slot="phone-header-title"]')?.textContent,
    ).toBe("워크스페이스 설정");
    expect(
      within(line).getByRole("link", { name: "뒤로" }).getAttribute("href"),
    ).toBe("/more");
  });
});

describe("the phone's list of the settings pages", () => {
  // Its groups and rows are pinned with the sidebar's (settings-areas.test.tsx).
  test("the way back to More ends the list, after the last group", async () => {
    setViewport({ width: 390, height: 844 });
    const { history } = renderAt("/more/settings", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const back = await screen.findByRole("link", { name: "메뉴로 돌아가기" });
    expect(back.getAttribute("href")).toBe("/more");
    expect(back.compareDocumentPosition(section("관리"))).toBe(
      Node.DOCUMENT_POSITION_PRECEDING,
    );
    const user = await setupUser();
    await user.click(back);
    await waitFor(() => expect(history.location.pathname).toBe("/more"));
  });

  for (const width of [390, 1440]) {
    test(`at ${width} a member, who has no settings, goes on to More, replacing the address`, async () => {
      setViewport({ width, height: 844 });
      const { history } = renderAt("/more/settings", {
        "GET /v1/auth/me": () => json(200, memberMe()),
      });
      await screen.findByRole("heading", { level: 1, name: "더보기" });
      expect(history.location.pathname).toBe("/more");
      expect(history.length).toBe(1);
    });
  }

  test("from md the address goes on to the first settings page, replacing itself", async () => {
    const { history } = renderAt("/more/settings", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    await waitFor(() =>
      expect(history.location.pathname).toBe("/settings/workspace"),
    );
    // Replaced, not pushed: back leaves the settings, not this address.
    await screen.findByRole("heading", { level: 1, name: "일반" });
    expect(history.length).toBe(1);
  });

  test("a row opens its page, whose way back is this list", async () => {
    setViewport({ width: 390, height: 844 });
    const { history } = renderAt("/more/settings", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const group = await waitFor(() => section("연결"));
    const user = await setupUser();
    await user.click(within(group).getByRole("link", { name: "MCP 서버" }));
    await waitFor(() =>
      expect(history.location.pathname).toBe("/settings/workspace/mcp-servers"),
    );
    const line = await waitFor(
      () => document.querySelector('[data-slot="phone-header"]') as HTMLElement,
    );
    expect(
      within(line).getByRole("link", { name: "뒤로" }).getAttribute("href"),
    ).toBe("/more/settings");
  });

  test("from md a settings page lists the pages in the sidebar, not in a screen of its own", async () => {
    renderAt("/settings/workspace/login", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    expect(
      within(nav).getByRole("link", { name: "MCP 서버" }).getAttribute("href"),
    ).toBe("/settings/workspace/mcp-servers");
    expect(screen.queryByRole("link", { name: "뒤로" })).toBeNull();
  });
});

describe("More's head", () => {
  test("the page has its own head; the phone's line on top says it instead", async () => {
    setViewport({ width: 390, height: 844 });
    renderAt("/more", { "GET /v1/auth/me": () => json(200, me()) });
    const title = await screen.findByRole("heading", {
      level: 1,
      name: "더보기",
    });
    expect(title.closest("[data-phone-titled]") !== null).toBe(true);
  });
});
