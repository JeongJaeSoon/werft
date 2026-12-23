import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import demo from "../demo/fixtures.json";
import {
  apiError,
  json,
  me,
  memberMe,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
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

// The admin rows of the prototype, each with what it holds under its name.
const ADMIN_ROWS = [
  ["현황지금 상태와 할 일", "/"],
  ["에이전트 관리설정, 권한, 루틴, Slack, GitHub", "/agents"],
  ["세션 관리모든 세션의 수, 목록은 볼 수 있는 것만", "/sessions"],
  ["사용량비용, 지금 도는 것, 도구, 에이전트 예산", "/operations"],
  ["성과성과와 그 비용", "/achievements"],
  ["구성원·팀사람, 팀, 초대", "/members"],
  ["워크스페이스 설정일반, 로그인, 연결·도구", "/more/settings"],
];

describe("More", () => {
  test("an admin sees every admin row, then the account: who, their settings, logout", async () => {
    setViewport({ width: 390, height: 844 });
    renderAt("/more", { "GET /v1/auth/me": () => json(200, me()) });
    await screen.findByRole("heading", { level: 1, name: "더보기" });
    await waitFor(() => expect(rows(section("관리"))).toEqual(ADMIN_ROWS));
    expect(rows(section("내 계정"))).toEqual([
      ["OWOwnerowner@example.com어드민", null],
      ["내 팀", "/teams"],
      ["언어·테마", "/settings/preferences"],
      ["연동 계정", "/settings/linked-accounts"],
      ["로그인 수단", "/settings/login-methods"],
      ["로그인 세션", "/settings/login-sessions"],
      ["API 키", "/settings/api-keys"],
      ["로그아웃", null],
    ]);
  });

  // The same rows as the sidebar gives them: the overview is the admins',
  // members and settings the managers'.
  test("a member sees no admin-only row, but the settings row: they read the achievement rules", async () => {
    renderAt("/more", { "GET /v1/auth/me": () => json(200, memberMe()) });
    await screen.findByRole("heading", { level: 1, name: "더보기" });
    // The rows keep what they hold under their names; only the settings row's
    // note names the managers' pages, so a member's has none.
    await waitFor(() =>
      expect(rows(section("관리"))).toEqual([
        ...ADMIN_ROWS.slice(1, 5),
        ["워크스페이스 설정", "/more/settings"],
      ]),
    );
    expect(
      within(section("내 계정")).getByText("멤버").closest("[data-slot]"),
    ).not.toBeNull();
  });

  test("the field on top opens the search dialog", async () => {
    setViewport({ width: 390, height: 844 });
    renderAt("/more", { "GET /v1/auth/me": () => json(200, me()) });
    const field = await screen.findByRole("button", {
      name: "에이전트, 세션, 화면 찾기",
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
      expect(rows(section("관리"))[0]).toEqual([
        "현황지금 상태와 할 일 1",
        "/",
      ]),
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
      expect(rows(section("관리"))[0]?.[0]).toBe("현황지금 상태와 할 일 1+"),
    );
  });

  // The overview reads these again on a 5 s beat; a count on a menu row must not.
  test("the to-do count reads each waiting session once", async () => {
    const id = randomUUID();
    const session = demo.responses["/v1/sessions?limit=15"].json.items[0];
    const { api } = renderAt("/more", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/sessions?status=needs_input": () =>
        json(200, { items: [{ ...session, id }], next_cursor: null }),
      [`GET /v1/sessions/${id}/pending-requests`]: () =>
        json(200, { items: [], answerable: true }),
    });
    const reads = () =>
      api.calls.filter(
        (call) => call.path === `/v1/sessions/${id}/pending-requests`,
      ).length;
    await waitFor(() => expect(reads()).toBe(1));
    await Bun.sleep(5_500);
    expect(reads()).toBe(1);
  }, 10_000);

  test("a row opens its page", async () => {
    const { history } = renderAt("/more", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const admin = await waitFor(() => section("관리"));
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
    await user.click(within(account).getByRole("link", { name: "내 팀" }));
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
    const admin = await waitFor(() => section("관리"));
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
  test("an owner's list shows the sidebar's groups, each row leading to its page", async () => {
    setViewport({ width: 390, height: 844 });
    renderAt("/more/settings", { "GET /v1/auth/me": () => json(200, me()) });
    await screen.findByRole("heading", { level: 1, name: "워크스페이스 설정" });
    await waitFor(() =>
      expect(rows(section("워크스페이스")).map(([, href]) => href)).toEqual([
        "/settings/workspace",
        "/settings/workspace/achievement-rules",
        "/settings/workspace/login",
        "/settings/workspace/limits",
        "/settings/workspace/api-keys",
        "/settings/workspace/permissions",
        "/settings/workspace/ownerless-agents",
        "/settings/workspace/audit-log",
      ]),
    );
    expect(rows(section("연결·도구"))).toEqual([
      ["앱 연동", "/settings/workspace/integrations/slack"],
      ["모델 프로바이더", "/settings/workspace/model-connections"],
      ["MCP 서버", "/settings/workspace/mcp-servers"],
      ["외부 접속 주소", "/settings/workspace/network-access"],
      ["스킬 라이브러리", "/settings/workspace/skills"],
      ["패키지", "/settings/workspace/runtime/packages"],
    ]);
    // The person's own settings follow, as in the sidebar.
    expect(rows(section("개인 설정"))).toEqual([
      ["언어·테마", "/settings/preferences"],
      ["연동 계정", "/settings/linked-accounts"],
      ["로그인 수단", "/settings/login-methods"],
      ["로그인 세션", "/settings/login-sessions"],
      ["API 키", "/settings/api-keys"],
    ]);
  });

  test("the way back to More ends the list, after the person's own settings", async () => {
    setViewport({ width: 390, height: 844 });
    const { history } = renderAt("/more/settings", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const back = await screen.findByRole("link", { name: "관리로 돌아가기" });
    expect(back.getAttribute("href")).toBe("/more");
    expect(back.compareDocumentPosition(section("개인 설정"))).toBe(
      Node.DOCUMENT_POSITION_PRECEDING,
    );
    const user = await setupUser();
    await user.click(back);
    await waitFor(() => expect(history.location.pathname).toBe("/more"));
  });

  test("a member's list holds the pages a member reads, then their own settings", async () => {
    setViewport({ width: 390, height: 844 });
    renderAt("/more/settings", {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await screen.findByRole("heading", { level: 1, name: "워크스페이스 설정" });
    await waitFor(() =>
      expect(rows(section("워크스페이스"))).toEqual([
        ["성과 규칙", "/settings/workspace/achievement-rules"],
      ]),
    );
    expect(screen.queryByRole("region", { name: "연결·도구" })).toBeNull();
    expect(rows(section("개인 설정")).map(([, href]) => href)).toEqual([
      "/settings/preferences",
      "/settings/linked-accounts",
      "/settings/login-methods",
      "/settings/login-sessions",
      "/settings/api-keys",
    ]);
  });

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

  test("from md a member's address goes on to the first page they read, the achievement rules, replacing itself", async () => {
    const { history } = renderAt("/more/settings", {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await waitFor(() =>
      expect(history.location.pathname).toBe(
        "/settings/workspace/achievement-rules",
      ),
    );
    expect(history.length).toBe(1);
  });

  test("a row opens its page, whose way back is this list", async () => {
    setViewport({ width: 390, height: 844 });
    const { history } = renderAt("/more/settings", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const group = await waitFor(() => section("연결·도구"));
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
  test("from md the page shows its own head; below md the header line says it", async () => {
    renderAt("/more", { "GET /v1/auth/me": () => json(200, me()) });
    const title = await screen.findByRole("heading", {
      level: 1,
      name: "더보기",
    });
    const head = title.closest('[data-slot="page-header"]');
    expect(head?.getAttribute("class")?.split(" ")).toContain("max-md:sr-only");
    expect(head?.textContent).toContain(
      "폰에서는 관리 화면과 내 계정이 여기 모입니다.",
    );
  });
});
