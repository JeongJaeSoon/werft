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
  ["사용량비용, 지금 도는 것, 도구, 에이전트 예산", "/operations/usage"],
  ["성과성과와 그 비용", "/achievements"],
  ["구성원·팀사람, 팀, 초대", "/members"],
  ["감사 기록누가 무엇을 바꿨는지", "/audit-log"],
  ["워크스페이스 설정조직, 연결·도구, 시스템", "/more/settings"],
];

const ACCOUNT_NOTE = "언어·테마, 계정 연결, 로그인한 기기, 개인 API 키";

describe("More", () => {
  test("an admin sees every admin row, then the account: who (leading to it), their teams, logout", async () => {
    setViewport({ width: 390, height: 844 });
    renderAt("/more", { "GET /v1/auth/me": () => json(200, me()) });
    await screen.findByRole("heading", { level: 1, name: "더보기" });
    await waitFor(() => expect(rows(section("관리"))).toEqual(ADMIN_ROWS));
    expect(rows(section("내 계정"))).toEqual([
      [`OWOwnerowner@example.com${ACCOUNT_NOTE}어드민`, "/account"],
      ["내 팀", "/teams"],
      ["로그아웃", null],
    ]);
  });

  test("the primary owner's own row says so, not admin", async () => {
    const who = me();
    renderAt("/more", {
      "GET /v1/auth/me": () =>
        json(200, { ...who, user: { ...who.user, primary_owner: true } }),
    });
    await screen.findByRole("heading", { level: 1, name: "더보기" });
    expect(rows(section("내 계정"))[0]).toEqual([
      `OWOwnerowner@example.com${ACCOUNT_NOTE}프라이머리 오너`,
      "/account",
    ]);
  });

  // The same rows as the sidebar gives them: the overview is the admins',
  // members, the audit log and settings the managers'.
  test("a member sees no admin-only row, and their account in its place", async () => {
    renderAt("/more", { "GET /v1/auth/me": () => json(200, memberMe()) });
    await screen.findByRole("heading", { level: 1, name: "더보기" });
    await waitFor(() =>
      expect(rows(section("관리"))).toEqual(ADMIN_ROWS.slice(1, 5)),
    );
    const account = within(section("내 계정"));
    expect(account.getAllByText("구성원")).toHaveLength(1);
    expect(account.getByText("구성원").closest("a")?.getAttribute("href")).toBe(
      "/account",
    );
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
  // Its groups and rows are pinned with the sidebar's (settings-areas.test.tsx).
  test("the way back to More ends the list, after the last group", async () => {
    setViewport({ width: 390, height: 844 });
    const { history } = renderAt("/more/settings", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const back = await screen.findByRole("link", { name: "관리로 돌아가기" });
    expect(back.getAttribute("href")).toBe("/more");
    expect(back.compareDocumentPosition(section("시스템 설정"))).toBe(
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
